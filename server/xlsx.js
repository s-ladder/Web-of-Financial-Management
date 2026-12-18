import { inflateRawSync } from 'node:zlib';

const MAX_XML_ENTRY_BYTES = 8 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 256;

function decodeXmlEntities(text) {
  return String(text ?? '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function columnLettersToIndex(letters) {
  let index = 0;
  for (let i = 0; i < letters.length; i += 1) {
    index = index * 26 + (letters.charCodeAt(i) - 64);
  }
  return index - 1;
}

function extractZipEntries(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw new Error('无效的 XLSX 文件。');
  }
  // Locate End of Central Directory (EOCD)
  const minOffset = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minOffset; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error('无法读取 XLSX 压缩结构。');

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  if (totalEntries > MAX_ZIP_ENTRIES || cdOffset >= buffer.length) {
    throw new Error('XLSX 文件结构超出支持范围。');
  }

  const entries = new Map();
  let offset = cdOffset;
  for (let entry = 0; entry < totalEntries; entry += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error('XLSX 目录损坏。');
    }
    const compressionMethod = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localHeaderOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLen).toString('utf8');
    offset += 46 + nameLen + extraLen + commentLen;

    if (!name.startsWith('xl/') || name.includes('..')) continue;
    if (uncompressedSize > MAX_XML_ENTRY_BYTES || compressedSize > buffer.length) {
      throw new Error('XLSX 工作表内容过大。');
    }
    if (localHeaderOffset + 30 > buffer.length || buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error('XLSX 文件头损坏。');
    }
    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length) throw new Error('XLSX 数据块越界。');

    const slice = buffer.subarray(dataStart, dataEnd);
    let content;
    if (compressionMethod === 0) {
      content = slice;
    } else if (compressionMethod === 8) {
      content = inflateRawSync(slice, { maxOutputLength: MAX_XML_ENTRY_BYTES });
    } else {
      throw new Error('不支持的 XLSX 压缩方式。');
    }
    entries.set(name, content.toString('utf8'));
  }
  return entries;
}

function parseSharedStrings(xml) {
  if (!xml) return [];
  const items = [];
  const siPattern = /<(?:[a-zA-Z_][\w.-]*:)?si(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z_][\w.-]*:)?si>/g;
  let siMatch;
  while ((siMatch = siPattern.exec(xml)) !== null) {
    const parts = [];
    const tPattern = /<(?:[a-zA-Z_][\w.-]*:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z_][\w.-]*:)?t>/g;
    let tMatch;
    while ((tMatch = tPattern.exec(siMatch[1])) !== null) {
      parts.push(decodeXmlEntities(tMatch[1]));
    }
    items.push(parts.join(''));
  }
  return items;
}

function firstWorksheetPath(entries) {
  const workbookXml = entries.get('xl/workbook.xml');
  const relsXml = entries.get('xl/_rels/workbook.xml.rels');
  if (workbookXml && relsXml) {
    const sheetMatch = /<(?:[a-zA-Z_][\w.-]*:)?sheet\b[^>]*\br:id="([^"]+)"/.exec(workbookXml);
    if (sheetMatch) {
      const rid = sheetMatch[1];
      const relPattern = /<(?:[a-zA-Z_][\w.-]*:)?Relationship\b([^>]+)>/g;
      let relMatch;
      while ((relMatch = relPattern.exec(relsXml)) !== null) {
        const attrs = relMatch[1];
        const idAttr = /\bId="([^"]+)"/.exec(attrs);
        const targetAttr = /\bTarget="([^"]+)"/.exec(attrs);
        if (idAttr?.[1] === rid && targetAttr?.[1]) {
          const target = targetAttr[1].replace(/^\/+/, '');
          return target.startsWith('xl/') ? target : `xl/${target}`;
        }
      }
    }
  }
  if (entries.has('xl/worksheets/sheet1.xml')) return 'xl/worksheets/sheet1.xml';
  const fallback = [...entries.keys()].find((key) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(key));
  if (!fallback) throw new Error('XLSX 中未找到工作表。');
  return fallback;
}

function parseWorksheetRows(sheetXml, sharedStrings) {
  const rows = [];
  const rowPattern = /<(?:[a-zA-Z_][\w.-]*:)?row\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z_][\w.-]*:)?row>/g;
  let rowMatch;
  while ((rowMatch = rowPattern.exec(sheetXml)) !== null) {
    const row = [];
    const cellPattern = /<(?:[a-zA-Z_][\w.-]*:)?c\b([^>]*)>([\s\S]*?)<\/(?:[a-zA-Z_][\w.-]*:)?c>/g;
    let cellMatch;
    let nextSequentialCol = 0;
    while ((cellMatch = cellPattern.exec(rowMatch[1])) !== null) {
      const attrs = cellMatch[1];
      const body = cellMatch[2];
      const refMatch = /\br="([A-Z]+)\d+"/.exec(attrs);
      const colIndex = refMatch ? columnLettersToIndex(refMatch[1]) : nextSequentialCol;
      nextSequentialCol = colIndex + 1;
      const typeMatch = /\bt="([^"]+)"/.exec(attrs);
      const cellType = typeMatch ? typeMatch[1] : '';

      let value = '';
      if (cellType === 'inlineStr') {
        const parts = [];
        const tPattern = /<(?:[a-zA-Z_][\w.-]*:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z_][\w.-]*:)?t>/g;
        let tMatch;
        while ((tMatch = tPattern.exec(body)) !== null) {
          parts.push(decodeXmlEntities(tMatch[1]));
        }
        value = parts.join('');
      } else {
        const vMatch = /<(?:[a-zA-Z_][\w.-]*:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z_][\w.-]*:)?v>/.exec(body);
        const raw = vMatch ? decodeXmlEntities(vMatch[1]) : '';
        if (cellType === 's') {
          const idx = Number(raw);
          value = Number.isInteger(idx) && sharedStrings[idx] !== undefined ? sharedStrings[idx] : '';
        } else {
          value = raw;
        }
      }
      while (row.length <= colIndex) row.push('');
      row[colIndex] = value;
    }
    if (row.some((cell) => cell.trim() !== '')) rows.push(row);
  }
  return rows;
}

export function parseXlsx(buffer) {
  const entries = extractZipEntries(buffer);
  const sharedStrings = parseSharedStrings(entries.get('xl/sharedStrings.xml'));
  const sheetPath = firstWorksheetPath(entries);
  const sheetXml = entries.get(sheetPath);
  if (!sheetXml) throw new Error('无法读取 XLSX 工作表数据。');
  return parseWorksheetRows(sheetXml, sharedStrings);
}
