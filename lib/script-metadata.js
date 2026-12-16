import fs from 'node:fs';

/*
 * Scripts can carry metadata in comments near the top:
 *
 *   #!/bin/bash
 *   # @name Start recording
 *   # @description Tells the HyperDeck to start recording
 *   echo "record" | nc 10.1.32.129 9993
 *
 * The GUI also writes @kind (slack, get), @text and @url for the commands it builds for you.
 * "#", "//" and "--" comments are all recognised, so the same works for Python, Node, AppleScript, etc.
 */

const META_KEYS = ['name', 'description', 'kind', 'text', 'url'];
const META_LINE = new RegExp(`^\\s*(?:#|//|--)\\s*@(${META_KEYS.join('|')})\\b[ \\t]*(.*?)\\s*$`);
const COMMENT_OR_BLANK = /^\s*(?:(?:#|\/\/|--).*)?$/;
const SLASH_LANGUAGES = /\b(node|nodejs|deno|bun|tsx|ts-node|swift)\b/;
const SLASH_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.ts', '.swift']);
const HEADER_BYTES = 4096;

export function isBinary(content) {
  return content.includes('\u0000');
}

/**
 * Splits a script into its shebang, metadata and the rest (the "body").
 */
export function parseScript(content) {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  let shebang = '';
  if (lines[0]?.startsWith('#!')) {
    shebang = lines.shift();
  }

  const meta = { name: '', description: '', kind: '', text: '', url: '' };
  const kept = [];
  let inHeader = true;
  for (const line of lines) {
    if (inHeader && COMMENT_OR_BLANK.test(line)) {
      const match = META_LINE.exec(line);
      if (match) {
        meta[match[1]] = match[1] === 'text' ? decodeText(match[2]) : match[2];
        continue;
      }
    }
    else {
      inHeader = false;
    }
    kept.push(line);
  }

  while (kept.length && kept[0].trim() === '') {
    kept.shift();
  }
  while (kept.length && kept[kept.length - 1].trim() === '') {
    kept.pop();
  }

  return { shebang, ...meta, body: kept.join('\n') };
}

/**
 * The comment marker to use when writing metadata into a script.
 */
export function commentPrefixFor(fileName = '', shebang = '') {
  const dot = fileName.lastIndexOf('.');
  const extension = dot > 0 ? fileName.slice(dot).toLowerCase() : '';
  if (SLASH_EXTENSIONS.has(extension) || SLASH_LANGUAGES.test(shebang)) {
    return '//';
  }
  return '#';
}

/**
 * Builds the file contents from its parts. parseScript(composeScript(x)) gives back x.
 */
export function composeScript({ shebang = '', name = '', description = '', kind = '', text = '', url = '', body = '', fileName = '' }) {
  const prefix = commentPrefixFor(fileName, shebang);
  const lines = [];
  if (shebang.trim()) {
    lines.push(shebang.trim());
  }
  if (oneLine(name)) {
    lines.push(`${prefix} @name ${oneLine(name)}`);
  }
  if (oneLine(description)) {
    lines.push(`${prefix} @description ${oneLine(description)}`);
  }
  if (oneLine(kind)) {
    lines.push(`${prefix} @kind ${oneLine(kind)}`);
  }
  if (text) {
    // JSON keeps line breaks and quotes in a message on one comment line.
    lines.push(`${prefix} @text ${JSON.stringify(text)}`);
  }
  if (oneLine(url)) {
    lines.push(`${prefix} @url ${oneLine(url)}`);
  }
  const trimmedBody = body.replace(/\r\n/g, '\n').replace(/^\s*\n/, '').replace(/\s+$/, '');
  if (trimmedBody) {
    lines.push(trimmedBody);
  }
  return lines.join('\n') + '\n';
}

/**
 * Reads just enough of a script to find its @name. Returns '' when there is none.
 */
export function readScriptName(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buffer = Buffer.alloc(HEADER_BYTES);
    const bytesRead = fs.readSync(fd, buffer, 0, HEADER_BYTES, 0);
    const header = buffer.subarray(0, bytesRead).toString('utf8');
    return isBinary(header) ? '' : parseScript(header).name;
  }
  catch {
    return '';
  }
  finally {
    if (fd !== undefined) {
      fs.closeSync(fd);
    }
  }
}

function decodeText(raw) {
  if (raw.startsWith('"')) {
    try {
      const value = JSON.parse(raw);
      if (typeof value === 'string') {
        return value;
      }
    }
    catch {
      // Hand-written; take it as is.
    }
  }
  return raw;
}

function oneLine(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}
