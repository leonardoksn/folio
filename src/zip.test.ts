import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { unzip, zip } from './zip.ts';

const bytes = async (b: Blob) => new Uint8Array(await b.arrayBuffer());
const text = (s: string) => new Blob([s]);

/** A one-entry archive made by hand, as another program might (method 0 stored, 8 deflate, …). */
function foreign(name: string, data: Uint8Array, method: number): Blob {
  const n = new TextEncoder().encode(name);
  const local = new DataView(new ArrayBuffer(30));
  local.setUint32(0, 0x04034b50, true);
  local.setUint16(26, n.length, true);
  const central = new DataView(new ArrayBuffer(46));
  central.setUint32(0, 0x02014b50, true);
  central.setUint16(10, method, true);
  central.setUint32(20, data.length, true);
  central.setUint16(28, n.length, true);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint32(12, 46 + n.length, true);
  end.setUint32(16, 30 + n.length + data.length, true);
  return new Blob([local.buffer, n, new Uint8Array(data), central.buffer, n, end.buffer]);
}

describe('zip / unzip', () => {
  it('brings back text, empty and binary files as they were', async () => {
    const binary = Uint8Array.from({ length: 70000 }, (_, i) => (i * 31) % 256);
    const archive = await zip([
      { name: 'library.json', blob: text('{"a":1}') },
      { name: 'empty', blob: new Blob([]) },
      { name: 'PDFs/Ἰλιάς – é.bin', blob: new Blob([binary]), date: new Date(2020, 4, 17, 13, 30) },
    ]);
    expect(archive.type).toBe('application/zip');
    const out = await unzip(archive);
    expect([...out.keys()]).toEqual(['library.json', 'empty', 'PDFs/Ἰλιάς – é.bin']);
    expect(await out.get('library.json')?.text()).toBe('{"a":1}');
    expect(out.get('empty')?.size).toBe(0);
    const part = out.get('PDFs/Ἰλιάς – é.bin');
    if (!part) throw new Error('missing PDFs/Ἰλιάς – é.bin');
    expect(await bytes(part)).toEqual(binary);
  });

  it('writes the CRC-32 of the contents', async () => {
    const archive = await zip([{ name: 'a', blob: text('123456789') }]);
    const view = new DataView(await archive.arrayBuffer());
    expect(view.getUint32(14, true)).toBe(0xcbf43926);
  });

  it('writes the date in DOS form, not before 1980', async () => {
    const stamp = async (date: Date) =>
      new DataView(await (await zip([{ name: 'a', blob: text('x'), date }])).arrayBuffer()).getUint16(12, true);
    expect(await stamp(new Date(2021, 2, 9))).toBe((41 << 9) | (3 << 5) | 9);
    expect((await stamp(new Date(1970, 0, 1))) >> 9).toBe(0);
  });

  it('tells which file it is on', async () => {
    const seen: number[] = [];
    await zip(
      [
        { name: 'a', blob: text('1') },
        { name: 'b', blob: text('2') },
      ],
      (i: number) => void seen.push(i),
    );
    expect(seen).toEqual([0, 1]);
  });

  it('makes a readable archive of nothing', async () => {
    expect((await unzip(await zip([]))).size).toBe(0);
  });

  it.each([new Blob([]), text('this is not an archive at all, not even close')])(
    'refuses what is not a ZIP (%#)',
    async (blob) => {
      await expect(unzip(blob)).rejects.toThrow('not a ZIP file');
    },
  );

  it('inflates squeezed entries', async () => {
    const plain = 'folio '.repeat(100);
    const out = await unzip(foreign('a.txt', deflateRawSync(plain), 8));
    expect(await out.get('a.txt')?.text()).toBe(plain);
  });

  it('skips directories and methods it does not know', async () => {
    expect((await unzip(foreign('dir/', new Uint8Array(), 0))).size).toBe(0);
    expect((await unzip(foreign('a', new Uint8Array([1]), 12))).size).toBe(0);
  });

  it('switches to ZIP64 past 65534 files', async () => {
    const empty = new Blob([]);
    const files = Array.from({ length: 0xffff }, (_, i) => ({ name: `${i}`, blob: empty }));
    const out = await unzip(await zip(files));
    expect(out.size).toBe(0xffff);
    expect(out.has('65534')).toBe(true);
  }, 60_000);
});
