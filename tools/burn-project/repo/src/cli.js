#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { myers, unified, applyUnified, stat, splitLines } = require('./diff');

const ANSI = {
  reset: '\x1b[0m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  cyan: '\x1b[36m',
  bold: '\x1b[1m',
};

function colorize(diffText) {
  const lines = diffText.split('\n');
  const out = [];
  for (const ln of lines) {
    if (ln.startsWith('---') || ln.startsWith('+++')) {
      out.push(ANSI.bold + ln + ANSI.reset);
    } else if (ln.startsWith('@@')) {
      out.push(ANSI.cyan + ln + ANSI.reset);
    } else if (ln.startsWith('+')) {
      out.push(ANSI.green + ln + ANSI.reset);
    } else if (ln.startsWith('-')) {
      out.push(ANSI.red + ln + ANSI.reset);
    } else {
      out.push(ln);
    }
  }
  return out.join('\n');
}

function usage() {
  const text = [
    'Usage:',
    '  tdiff diff <a.txt> <b.txt> [--color]',
    '  tdiff patch <file.txt> <patch.diff>',
    '',
    'Commands:',
    '  diff    print unified diff of two files',
    '  patch   apply a unified diff to a file in place',
  ].join('\n');
  return text + '\n';
}

function readText(file) {
  return fs.readFileSync(file, 'utf8');
}

function normalizeEol(text) {
  // Normalize CRLF to LF for comparison; the CLI reads/writes text as-is
  // otherwise, but diff comparison should ignore line ending differences.
  return text.replace(/\r\n/g, '\n');
}

function main(argv) {
  const args = argv.slice(2);
  if (args.length === 0) {
    process.stderr.write(usage());
    process.exitCode = 2;
    return;
  }

  const command = args[0];

  if (command === 'diff') {
    const rest = args.slice(1);
    let color = false;
    const files = [];
    for (const a of rest) {
      if (a === '--color') {
        color = true;
      } else {
        files.push(a);
      }
    }
    if (files.length !== 2) {
      process.stderr.write('Error: diff requires exactly two files\n\n');
      process.stderr.write(usage());
      process.exitCode = 2;
      return;
    }

    const [fileA, fileB] = files;
    let textA;
    let textB;
    try {
      textA = normalizeEol(readText(fileA));
      textB = normalizeEol(readText(fileB));
    } catch (err) {
      process.stderr.write(`Error reading files: ${err.message}\n`);
      process.exitCode = 1;
      return;
    }

    const a = splitLines(textA);
    const b = splitLines(textB);
    const script = myers(a, b);
    const s = stat(script);

    if (s.added === 0 && s.removed === 0) {
      // No differences; print nothing (like real diff) unless color wanted.
      return;
    }

    const headerA = `--- ${fileA}\n`;
    const headerB = `+++ ${fileB}\n`;
    const body = unified(script, { context: 3 });
    const full = headerA + headerB + body;

    const out = color ? colorize(full) : full;
    process.stdout.write(out);
    return;
  }

  if (command === 'patch') {
    const files = args.slice(1);
    if (files.length !== 2) {
      process.stderr.write('Error: patch requires two files\n\n');
      process.stderr.write(usage());
      process.exitCode = 2;
      return;
    }
    const [target, patchFile] = files;

    let original;
    let patchText;
    try {
      original = readText(target);
      patchText = readText(patchFile);
    } catch (err) {
      process.stderr.write(`Error reading files: ${err.message}\n`);
      process.exitCode = 1;
      return;
    }

    let patched;
    try {
      patched = applyUnified(original, patchText);
    } catch (err) {
      process.stderr.write(`Patch failed: ${err.message}\n`);
      process.exitCode = 1;
      return;
    }

    try {
      fs.writeFileSync(target, patched, 'utf8');
    } catch (err) {
      process.stderr.write(`Error writing file: ${err.message}\n`);
      process.exitCode = 1;
      return;
    }

    process.stdout.write(`Patched ${target}\n`);
    return;
  }

  process.stderr.write(`Unknown command: ${command}\n\n`);
  process.stderr.write(usage());
  process.exitCode = 2;
}

if (require.main === module) {
  main(process.argv);
}

module.exports = { main };
