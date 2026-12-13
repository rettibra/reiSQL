#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { ReiSqlEngine } from './engine.js';
import { ReiSqlError, formatReiSqlError } from './errors.js';
import { formatExecutionResult } from './formatter.js';
import { DEFAULT_SECURITY_LIMITS } from './limits.js';
import { validateDirectoryPath, validateRegularFilePath } from './security.js';

const REPL_HELP_TEXT = `
🌸 reiSQL Cute Command Reference
────────────────────────────────────────────────────────
Statements (end with ';', '~', or ':3', optional prefix 'PLEASE'):
  SUMMON_BOX <name> (<col> INT|NUM|TEXT|BOOL, ...)~
  POOF_BOX <name>~
  LIST_BOXES~
  PEEK_SCHEMA <name>~
  PUT_IN <name> [(col1, ...)] VALUES (v1, ...)~
  PEEK <cols|*> FROM <name> [WHEN <cond>] [SORT <col> ASC|DESC] [ONLY <n>]~
  PAT_UPDATE <name> SET <col=val, ...> [WHEN <cond>]~
  BYE_BYE FROM <name> [WHEN <cond>]~

Literals & Operators:
  Booleans : YES / NO (or true / false)
  WHEN ops : =, !=, >, <, >=, <=, LIKE ('%' & '_'), AND, OR, NOT, (...)

REPL Commands:
  .help         Show this cute cheat sheet
  .boxes        List all summoned boxes
  .exit         Save & exit (or type 'nighty_night')
`.trim();

function hasUnbalancedSyntax(input: string): boolean {
  let parenDepth = 0;
  let quote: '"' | "'" | null = null;
  let escaped = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if ((ch === '-' && input[i + 1] === '-') || ch === '#') {
      while (i < input.length && input[i] !== '\n') i++;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(') {
      parenDepth++;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
    }
  }

  return quote !== null || parenDepth > 0;
}

function parseCliArgs(argv: string[]): {
  dataDir: string;
  auditLogPath?: string;
  scriptPath?: string;
  execQuery?: string;
  showHelp: boolean;
} {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const defaultDataDir = process.env.REISQL_DATA_DIR
    ? validateDirectoryPath(process.env.REISQL_DATA_DIR, 'REISQL_DATA_DIR')
    : path.resolve(__dirname, '..', '..', 'data');

  let dataDir = defaultDataDir;
  let auditLogPath = process.env.REISQL_AUDIT_LOG
    ? validateRegularFilePath(process.env.REISQL_AUDIT_LOG, undefined, 'REISQL_AUDIT_LOG')
    : undefined;
  let scriptPath: string | undefined;
  let execQuery: string | undefined;
  let showHelp = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      showHelp = true;
    } else if (arg === '--data' || arg === '-d') {
      const next = argv[++i];
      if (!next) {
        throw new ReiSqlError('VALIDATION_ERROR', `Flag '${arg}' requires a directory path`);
      }
      dataDir = validateDirectoryPath(next, 'data directory');
    } else if (arg === '--audit-log') {
      const next = argv[++i];
      if (!next) {
        throw new ReiSqlError('VALIDATION_ERROR', "Flag '--audit-log' requires a file path");
      }
      auditLogPath = validateRegularFilePath(next, undefined, 'audit log path');
    } else if (arg === '--exec' || arg === '-e') {
      const next = argv[++i];
      if (next === undefined) {
        throw new ReiSqlError('VALIDATION_ERROR', `Flag '${arg}' requires a query string`);
      }
      execQuery = next;
    } else if (arg.startsWith('-')) {
      throw new ReiSqlError('VALIDATION_ERROR', `Unknown CLI flag '${arg}'`);
    } else if (!scriptPath) {
      scriptPath = validateRegularFilePath(arg, undefined, 'script path');
    } else {
      throw new ReiSqlError('VALIDATION_ERROR', 'Multiple script files provided; expected at most one');
    }
  }

  return { dataDir, auditLogPath, scriptPath, execQuery, showHelp };
}

function runSource(engine: ReiSqlEngine, source: string): boolean {
  try {
    const results = engine.executeSource(source);
    for (const res of results) {
      console.log(formatExecutionResult(res));
    }
    return true;
  } catch (err) {
    console.error(formatReiSqlError(err));
    return false;
  }
}

async function startRepl(engine: ReiSqlEngine): Promise<void> {
  const isInteractive = Boolean(process.stdin.isTTY);
  if (isInteractive) {
    console.log('🌸✨ Welcome to reiSQL v1.0.0! ✨🌸');
    console.log(`📦 Data folder: ${path.basename(engine.getDataDir())}`);
    console.log("Type '.help' for cute commands, or 'nighty_night' / '.exit' to quit~\n");
  }

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: isInteractive ? 'reiSQL> ' : '',
    terminal: isInteractive
  });

  let buffer = '';

  const promptNext = () => {
    if (!isInteractive) return;
    rl.setPrompt(buffer ? '  ...> ' : 'reiSQL> ');
    rl.prompt();
  };

  if (isInteractive) {
    rl.prompt();
  }

  return new Promise<void>((resolve) => {
    let closedByCommand = false;

    rl.on('line', (rawLine) => {
      const trimmed = rawLine.trim();

      if (!buffer) {
        if (!trimmed) {
          promptNext();
          return;
        }
        const normalizedCmd = trimmed.replace(/[;~]+$|:3$/g, '').trim().toLowerCase();
        if (normalizedCmd === '.exit' || normalizedCmd === 'nighty_night') {
          closedByCommand = true;
          console.log('🌙 Nighty-night! Sweet dreams, all your boxes are tucked safely away~');
          rl.close();
          return;
        }
        if (normalizedCmd === '.help') {
          console.log(REPL_HELP_TEXT);
          promptNext();
          return;
        }
        if (normalizedCmd === '.boxes') {
          runSource(engine, 'LIST_BOXES~');
          promptNext();
          return;
        }
      }

      const nextBuffer = buffer ? `${buffer}\n${rawLine}` : rawLine;
      if (nextBuffer.length > DEFAULT_SECURITY_LIMITS.maxQueryLength) {
        buffer = '';
        console.error(
          formatReiSqlError(
            new ReiSqlError(
              'LIMIT_ERROR',
              `REPL input exceeds maximum length of ${DEFAULT_SECURITY_LIMITS.maxQueryLength} characters`
            )
          )
        );
        promptNext();
        return;
      }
      buffer = nextBuffer;

      if (hasUnbalancedSyntax(buffer)) {
        promptNext();
        return;
      }

      const toRun = buffer;
      buffer = '';
      runSource(engine, toRun);
      promptNext();
    });

    rl.on('close', () => {
      if (!closedByCommand && buffer.trim()) {
        runSource(engine, buffer);
        buffer = '';
      }
      resolve();
    });
  });
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));

  if (args.showHelp) {
    console.log(
      `Usage: reisql [script.reisql] [--data <dir>] [--audit-log <file>] [--exec "<query>"]\n\n${REPL_HELP_TEXT}`
    );
    return;
  }

  const engine = new ReiSqlEngine(args.dataDir, {
    auditLogPath: args.auditLogPath
  });

  if (args.execQuery !== undefined) {
    const ok = runSource(engine, args.execQuery);
    if (!ok) process.exitCode = 1;
    return;
  }

  if (args.scriptPath) {
    if (!fs.existsSync(args.scriptPath)) {
      console.error(`💫 Oopsie! [VALIDATION_ERROR]: Script file '${path.basename(args.scriptPath)}' was not found`);
      process.exitCode = 1;
      return;
    }
    const stat = fs.statSync(args.scriptPath);
    if (stat.size > DEFAULT_SECURITY_LIMITS.maxScriptBytes) {
      console.error(
        formatReiSqlError(
          new ReiSqlError(
            'LIMIT_ERROR',
            `Script file exceeds maximum allowed size of ${DEFAULT_SECURITY_LIMITS.maxScriptBytes} bytes`
          )
        )
      );
      process.exitCode = 1;
      return;
    }
    const content = fs.readFileSync(args.scriptPath, 'utf8');
    const ok = runSource(engine, content);
    if (!ok) process.exitCode = 1;
    return;
  }

  await startRepl(engine);
}

main().catch((err) => {
  console.error(formatReiSqlError(err));
  process.exitCode = 1;
});
