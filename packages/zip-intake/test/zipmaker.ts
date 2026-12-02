import { crc32, deflateRawSync } from 'node:zlib';

/** Test helper: builds ZIP archives, including malicious ones (lying sizes, hostile names, link modes, overlaps). */
export interface MakeEntry {
  name: string;
  data?: Buffer;
  method?: number; // 0 stored, 8 deflate; other values are written as given (data is stored)
  unixMode?: number; // e.g. 0o120777 for a symbolic link
  flags?: number;
  lie?: { uncompressedSize?: number; compressedSize?: number; crc?: number };
  sameDataAs?: number; // index of an earlier entry whose local data this entry points at (overlap)
}
export interface MakeOptions { zip64?: boolean }

export function makeZip(entries: MakeEntry[], opts: MakeOptions = {}): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  const offsets: number[] = [];
  const sizes: { comp: number; uncomp: number; crc: number }[] = [];
  let offset = 0;
  entries.forEach((e, i) => {
    const raw = e.data ?? Buffer.alloc(0);
    const method = e.method ?? 8;
    const comp = e.name.endsWith('/') ? Buffer.alloc(0) : method === 8 ? deflateRawSync(raw) : raw;
    const crc = crc32(raw);
    const nameBytes = Buffer.from(e.name, 'utf8');
    if (e.sameDataAs !== undefined) {
      offsets.push(offsets[e.sameDataAs]!);
      sizes.push(sizes[e.sameDataAs]!);
      return;
    }
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE((e.flags ?? 0x800) & ~0, 6); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(nameBytes.length, 26);
    offsets.push(offset); sizes.push({ comp: comp.length, uncomp: raw.length, crc });
    parts.push(local, nameBytes, comp);
    offset += 30 + nameBytes.length + comp.length;
    void i;
  });
  const cdStart = offset;
  entries.forEach((e, i) => {
    const nameBytes = Buffer.from(e.name, 'utf8');
    const s = sizes[i]!;
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(e.unixMode !== undefined ? (3 << 8) | 20 : 20, 4); cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(e.flags ?? 0x800, 8); cd.writeUInt16LE(e.method ?? 8, 10);
    cd.writeUInt32LE(e.lie?.crc ?? s.crc, 16); cd.writeUInt32LE(e.lie?.compressedSize ?? s.comp, 20); cd.writeUInt32LE(e.lie?.uncompressedSize ?? s.uncomp, 24);
    cd.writeUInt16LE(nameBytes.length, 28);
    if (e.unixMode !== undefined) cd.writeUInt32LE(((e.unixMode << 16) >>> 0), 38);
    cd.writeUInt32LE(offsets[i]!, 42);
    central.push(cd, nameBytes);
    offset += 46 + nameBytes.length;
  });
  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(opts.zip64 ? 0xffff : entries.length, 8); eocd.writeUInt16LE(opts.zip64 ? 0xffff : entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12); eocd.writeUInt32LE(cdStart, 16);
  return Buffer.concat([...parts, cdBuf, eocd]);
}

/** A minimal Word-shaped archive, plus any extra parts (for active-content cases). */
export function makeDocx(extra: { name: string; data?: Buffer }[] = [], contentTypes = '<Types/>'): Buffer {
  return makeZip([
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes) },
    { name: 'word/document.xml', data: Buffer.from('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>x</w:t></w:r></w:p></w:body></w:document>') },
    ...extra.map((x) => ({ name: x.name, data: x.data ?? Buffer.from('x') })),
  ]);
}
