const ZipWriter = (() => {
  const encoder = new TextEncoder();
  const crcTable = buildCrcTable();

  function create(files) {
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const file of files) {
      const nameBytes = encoder.encode(normalizePath(file.path));
      const data = toUint8Array(file.data);
      const crc = crc32(data);
      const { time, date } = dosDateTime(file.lastModified ? new Date(file.lastModified) : new Date());
      const localHeader = makeLocalHeader(nameBytes, data, crc, time, date);
      const centralHeader = makeCentralHeader(nameBytes, data, crc, time, date, offset);

      localParts.push(localHeader, data);
      centralParts.push(centralHeader);
      offset += localHeader.length + data.length;
    }

    const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
    const endRecord = makeEndRecord(files.length, centralSize, offset);

    return new Blob([...localParts, ...centralParts, endRecord], {
      type: "application/zip"
    });
  }

  function makeLocalHeader(nameBytes, data, crc, time, date) {
    const header = new Uint8Array(30 + nameBytes.length);
    const view = new DataView(header.buffer);

    writeCommonHeader(view, 0x04034b50, time, date, crc, data.length);
    view.setUint16(26, nameBytes.length, true);
    header.set(nameBytes, 30);

    return header;
  }

  function makeCentralHeader(nameBytes, data, crc, time, date, offset) {
    const header = new Uint8Array(46 + nameBytes.length);
    const view = new DataView(header.buffer);

    view.setUint32(0, 0x02014b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, 20, true);
    view.setUint16(8, 0x0800, true);
    view.setUint16(10, 0, true);
    view.setUint16(12, time, true);
    view.setUint16(14, date, true);
    view.setUint32(16, crc, true);
    view.setUint32(20, data.length, true);
    view.setUint32(24, data.length, true);
    view.setUint16(28, nameBytes.length, true);
    view.setUint16(42, 0, true);
    view.setUint32(42, offset, true);
    header.set(nameBytes, 46);

    return header;
  }

  function makeEndRecord(fileCount, centralSize, centralOffset) {
    const record = new Uint8Array(22);
    const view = new DataView(record.buffer);

    view.setUint32(0, 0x06054b50, true);
    view.setUint16(8, fileCount, true);
    view.setUint16(10, fileCount, true);
    view.setUint32(12, centralSize, true);
    view.setUint32(16, centralOffset, true);

    return record;
  }

  function writeCommonHeader(view, signature, time, date, crc, size) {
    view.setUint32(0, signature, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, 0x0800, true);
    view.setUint16(8, 0, true);
    view.setUint16(10, time, true);
    view.setUint16(12, date, true);
    view.setUint32(14, crc, true);
    view.setUint32(18, size, true);
    view.setUint32(22, size, true);
  }

  function toUint8Array(data) {
    if (data instanceof Uint8Array) {
      return data;
    }

    if (data instanceof ArrayBuffer) {
      return new Uint8Array(data);
    }

    return encoder.encode(String(data));
  }

  function normalizePath(path) {
    return String(path)
      .replace(/\\/g, "/")
      .replace(/^\/+/, "")
      .replace(/\.\.(\/|$)/g, "")
      .replace(/[^\w./() -]/g, "_");
  }

  function dosDateTime(date) {
    const year = Math.max(date.getFullYear(), 1980);

    return {
      time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
      date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
    };
  }

  function crc32(data) {
    let crc = 0xffffffff;

    for (const byte of data) {
      crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
    }

    return (crc ^ 0xffffffff) >>> 0;
  }

  function buildCrcTable() {
    const table = new Uint32Array(256);

    for (let i = 0; i < 256; i += 1) {
      let crc = i;

      for (let bit = 0; bit < 8; bit += 1) {
        crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
      }

      table[i] = crc >>> 0;
    }

    return table;
  }

  return { create };
})();
