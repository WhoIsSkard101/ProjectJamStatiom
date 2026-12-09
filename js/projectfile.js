// The .pjs project file: one file that holds everything (pads, settings,
// per-pad BPMs and modes, and the original sample files, byte for byte).
//
// Layout:
//   "PJS1"                      4 bytes magic
//   uint32 LE  header length    4 bytes
//   header (UTF-8 JSON)         { project, samples: [{ id, name, type, offset, length }] }
//   sample bytes, concatenated

const MAGIC = 'PJS1';

/**
 * @param {object} project plain project data
 * @param {{id:string,name:string,type:string,bytes:ArrayBuffer}[]} samples
 * @returns {ArrayBuffer}
 */
export function packProject(project, samples) {
  let offset = 0;
  const index = samples.map((s) => {
    const entry = { id: s.id, name: s.name, type: s.type || '', offset, length: s.bytes.byteLength };
    offset += s.bytes.byteLength;
    return entry;
  });
  const header = new TextEncoder().encode(JSON.stringify({ project, samples: index }));
  const out = new Uint8Array(8 + header.byteLength + offset);
  for (let i = 0; i < 4; i++) out[i] = MAGIC.charCodeAt(i);
  new DataView(out.buffer).setUint32(4, header.byteLength, true);
  out.set(header, 8);
  const base = 8 + header.byteLength;
  samples.forEach((s, i) => out.set(new Uint8Array(s.bytes), base + index[i].offset));
  return out.buffer;
}

/**
 * @param {ArrayBuffer} buffer
 * @returns {{project:object, samples:{id:string,name:string,type:string,bytes:ArrayBuffer}[]}}
 */
export function unpackProject(buffer) {
  const bytes = new Uint8Array(buffer);
  const magic = String.fromCharCode(...bytes.subarray(0, 4));
  if (magic !== MAGIC) throw new Error('Not a Pocket Jam Station project file');
  const headerLength = new DataView(buffer).getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + headerLength)));
  const base = 8 + headerLength;
  const samples = header.samples.map((s) => ({
    id: s.id,
    name: s.name,
    type: s.type,
    bytes: buffer.slice(base + s.offset, base + s.offset + s.length),
  }));
  return { project: header.project, samples };
}
