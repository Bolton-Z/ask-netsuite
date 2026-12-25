(function (global) {
  'use strict';

  // Standard IEEE 802.3 CRC32 lookup table
  const CRC_TABLE = (function () {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      }
      t[i] = c >>> 0;
    }
    return t;
  })();

  function toUtf8Bytes(input) {
    if (input instanceof Uint8Array) return input;
    const str = String(input == null ? '' : input);
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(str);
    }
    // Minimal Node/legacy fallback
    if (typeof Buffer !== 'undefined') {
      return new Uint8Array(Buffer.from(str, 'utf8'));
    }
    const out = [];
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if (code < 0x80) out.push(code);
      else if (code < 0x800) out.push(0xC0 | (code >> 6), 0x80 | (code & 0x3F));
      else out.push(0xE0 | (code >> 12), 0x80 | ((code >> 6) & 0x3F), 0x80 | (code & 0x3F));
    }
    return new Uint8Array(out);
  }

  function crc32(input) {
    const bytes = toUtf8Bytes(input);
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    }
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function u16(arr, offset, val) {
    arr[offset] = val & 0xFF;
    arr[offset + 1] = (val >>> 8) & 0xFF;
  }

  function u32(arr, offset, val) {
    arr[offset] = val & 0xFF;
    arr[offset + 1] = (val >>> 8) & 0xFF;
    arr[offset + 2] = (val >>> 16) & 0xFF;
    arr[offset + 3] = (val >>> 24) & 0xFF;
  }

  /**
   * Build a valid uncompressed ZIP (Store method 0) with UTF-8 filenames (flag 0x0800).
   * @param {Array<{path: string, content: string|Uint8Array}>} files
   * @returns {Uint8Array}
   */
  function createZipBytes(files) {
    const list = Array.isArray(files) ? files : [];
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const f of list) {
      const cleanPath = String(f.path || 'file.txt').replace(/^\/+/, '');
      const nameBytes = toUtf8Bytes(cleanPath);
      const dataBytes = toUtf8Bytes(f.content);
      const crc = crc32(dataBytes);
      const len = dataBytes.length;

      // Local file header (30 bytes + filename + data)
      const localHeader = new Uint8Array(30 + nameBytes.length);
      u32(localHeader, 0, 0x04034B50); // PK\x03\x04
      u16(localHeader, 4, 20);         // version needed
      u16(localHeader, 6, 0x0800);     // UTF-8 filename flag
      u16(localHeader, 8, 0);          // compression: STORE
      u16(localHeader, 10, 0);         // mod time
      u16(localHeader, 12, 0x5421);    // mod date
      u32(localHeader, 14, crc);
      u32(localHeader, 18, len);
      u32(localHeader, 22, len);
      u16(localHeader, 26, nameBytes.length);
      u16(localHeader, 28, 0);         // extra len
      localHeader.set(nameBytes, 30);

      // Central directory entry (46 bytes + filename)
      const cd = new Uint8Array(46 + nameBytes.length);
      u32(cd, 0, 0x02014B50); // PK\x01\x02
      u16(cd, 4, 20);         // version made by
      u16(cd, 6, 20);         // version needed
      u16(cd, 8, 0x0800);     // UTF-8 flag
      u16(cd, 10, 0);         // STORE
      u16(cd, 12, 0);
      u16(cd, 14, 0x5421);
      u32(cd, 16, crc);
      u32(cd, 20, len);
      u32(cd, 24, len);
      u16(cd, 28, nameBytes.length);
      u16(cd, 30, 0);
      u16(cd, 32, 0);
      u16(cd, 34, 0);
      u16(cd, 36, 0);
      u32(cd, 38, 0);
      u32(cd, 42, offset);
      cd.set(nameBytes, 46);

      localParts.push(localHeader, dataBytes);
      centralParts.push(cd);
      offset += localHeader.length + dataBytes.length;
    }

    const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
    const eocd = new Uint8Array(22);
    u32(eocd, 0, 0x06054B50); // PK\x05\x06
    u16(eocd, 4, 0);
    u16(eocd, 6, 0);
    u16(eocd, 8, list.length);
    u16(eocd, 10, list.length);
    u32(eocd, 12, centralSize);
    u32(eocd, 16, offset);
    u16(eocd, 20, 0);

    const totalSize = offset + centralSize + eocd.length;
    const out = new Uint8Array(totalSize);
    let pos = 0;
    for (const part of localParts) { out.set(part, pos); pos += part.length; }
    for (const part of centralParts) { out.set(part, pos); pos += part.length; }
    out.set(eocd, pos);
    return out;
  }

  function downloadZip(filename, files) {
    const bytes = createZipBytes(files);
    const blob = new Blob([bytes], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || 'ask-netsuite-sdf-pack.zip';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 500);
  }

  const api = { crc32, createZipBytes, downloadZip };
  if (global) global.AskNsZip = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
