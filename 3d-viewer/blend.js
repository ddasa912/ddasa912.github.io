// .blend 파일을 읽어 화면에 그릴 메시, 재질, 그림으로 바꾼다. index.html이 모듈 워커로 실행한다.
// 파일 안에 구조체 정의(DNA1 블록)가 함께 들어 있어서, 버전이 달라도 필드 이름으로 찾아 읽는다.
import { decompress as unzstd } from './lib/fzstd.js';

/* ───────── 압축 풀기 ───────── */
async function gunzip(u8) {
  const s = new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
// 블렌더 3.0부터는 zstd 조각을 이어 붙이고 끝에 조각 목록을 둔다. 목록이 있으면 메모리를 한 번만 잡는다.
function unzstdFrames(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), n = u8.length;
  if (n > 17 && dv.getUint32(n - 4, true) === 0x8F92EAB1) {
    const frames = dv.getUint32(n - 9, true), step = dv.getUint8(n - 5) & 128 ? 12 : 8;
    const table = n - 9 - frames * step;
    if (table > 0) {
      let total = 0;
      for (let i = 0; i < frames; i++) total += dv.getUint32(table + i * step + 4, true);
      const out = new Uint8Array(total);
      for (let i = 0, a = 0, b = 0; i < frames; i++) {
        const c = dv.getUint32(table + i * step, true), d = dv.getUint32(table + i * step + 4, true);
        out.set(unzstd(u8.subarray(a, a + c)), b);
        a += c; b += d;
      }
      return out;
    }
  }
  return unzstd(u8);
}

/* ───────── 파일 구조 ───────── */
class BlendFile {
  static async open(buf) {
    let u8 = new Uint8Array(buf);
    if (u8[0] === 0x1f && u8[1] === 0x8b) u8 = await gunzip(u8);
    else if (u8[0] === 0x28 && u8[1] === 0xb5 && u8[2] === 0x2f && u8[3] === 0xfd) u8 = unzstdFrames(u8);
    return new BlendFile(u8);
  }
  constructor(u8) {
    this.u8 = u8;
    this.dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    if (this.text(0, 7) !== 'BLENDER') throw new Error('NOT_BLEND');
    let p;
    const big = u8[7] === 0x31;               // 5.0부터: "BLENDER17-01v0500"
    if (big) { this.ptr = 8; this.version = +this.text(13, 4); p = 17; }
    else {
      this.ptr = u8[7] === 0x2d ? 8 : 4;
      if (u8[8] === 0x56) throw new Error('BIG_ENDIAN');
      this.version = +this.text(9, 3); p = 12;
    }
    const dv = this.dv, P = this.ptr;
    // 주소는 데이터블록(물체, 메시 등) 안에서만 유일하다. 다른 데이터블록이 같은 주소를 다시 쓸 수 있다.
    this.ids = new Map(); this.byCode = new Map();
    let dna = 0, group = new Map();
    while (p + 16 + P <= u8.length) {
      const code = this.text(p, 4), b = { code, addr: 0, sdna: 0, off: 0, len: 0, n: 0 };
      if (code === 'ENDB') { this.complete = true; break; }
      if (big) { b.sdna = dv.getUint32(p + 4, true); b.addr = this.addr(p + 8); b.len = Number(dv.getBigInt64(p + 16, true)); b.n = Number(dv.getBigInt64(p + 24, true)); p += 32; }
      else { b.len = dv.getUint32(p + 4, true); b.addr = this.addr(p + 8); b.sdna = dv.getUint32(p + 8 + P, true); b.n = dv.getUint32(p + 12 + P, true); p += 16 + P; }
      b.off = p; p += b.len;
      if (b.len < 0 || p > u8.length) break;
      if (code === 'DNA1') dna = b.off;
      else {
        if (code !== 'DATA') { group = new Map(); this.ids.set(b.addr, b); const l = this.byCode.get(code); l ? l.push(b) : this.byCode.set(code, [b]); }
        group.set(b.addr, b); b.group = group;
      }
    }
    if (!dna) throw new Error('TRUNCATED');
    this.readDna(dna);
  }
  // 주소는 비교에만 쓴다. 64비트 주소는 숫자로 정확히 담기지 않을 수 있어 그때만 문자열로 둔다.
  addr(o) {
    if (this.ptr === 4) return this.dv.getUint32(o, true);
    const lo = this.dv.getUint32(o, true), hi = this.dv.getUint32(o + 4, true);
    return hi < 0x200000 ? hi * 4294967296 + lo : hi + ':' + lo;
  }
  text(o, max) {
    let s = '', bytes = this.u8, e = o;
    while (e < o + max && bytes[e]) e++;
    for (let i = o; i < e; i++) if (bytes[i] > 127) return new TextDecoder().decode(bytes.slice(o, e));
    for (let i = o; i < e; i++) s += String.fromCharCode(bytes[i]);
    return s;
  }
  readDna(d) {
    const dv = this.dv, u8 = this.u8;
    let q = d + 8;
    const strings = () => {
      const n = dv.getUint32(q, true), out = []; q += 4;
      for (let i = 0; i < n; i++) { let e = q; while (u8[e]) e++; out.push(this.text(q, e - q)); q = e + 1; }
      return out;
    };
    const align = () => { q = d + ((q - d + 3) & ~3) + 4; };   // 4바이트 맞춤 + 다음 표의 이름표
    const names = strings(); align();
    const types = strings(); align();
    const sizes = types.map(() => { const v = dv.getUint16(q, true); q += 2; return v; }); align();
    const n = dv.getUint32(q, true); q += 4;
    this.structs = []; this.byType = new Map();
    for (let i = 0; i < n; i++) {
      const ti = dv.getUint16(q, true), cnt = dv.getUint16(q + 2, true); q += 4;
      const st = { name: types[ti], size: sizes[ti], fields: new Map() };
      let off = 0;
      for (let j = 0; j < cnt; j++, q += 4) {
        const t = dv.getUint16(q, true), nm = names[dv.getUint16(q + 2, true)];
        const isPtr = nm[0] === '*' || nm[0] === '(';
        let count = 1;
        for (const m of nm.matchAll(/\[(\d+)\]/g)) count *= +m[1];
        const key = nm.replace(/^[(*]+/, '').replace(/[)[].*$/, '');
        st.fields.set(key, { off, type: types[t], isPtr, count });
        off += (isPtr ? this.ptr : sizes[t]) * count;
      }
      this.structs.push(st); this.byType.set(st.name, st);
    }
  }
  find(addr, from) { return from.group.get(addr) || this.ids.get(addr); }
  at(block, i = 0, type) {               // 블록 안의 i번째 구조체
    if (!block) return null;
    const st = type ? this.byType.get(type) : this.structs[block.sdna];
    return st && block.off + (i + 1) * st.size <= block.off + block.len ? new Rec(this, st, block.off + i * st.size, block) : null;
  }
  all(code) { return (this.byCode.get(code) || []).map(b => this.at(b)).filter(Boolean); }
}

const READ = {
  float: [4, 'getFloat32'], double: [8, 'getFloat64'], int: [4, 'getInt32'], short: [2, 'getInt16'], ushort: [2, 'getUint16'],
  char: [1, 'getUint8'], uchar: [1, 'getUint8'], int8_t: [1, 'getInt8'], uint8_t: [1, 'getUint8'], bool: [1, 'getUint8'],
  int64_t: [8, 'getBigInt64'], uint64_t: [8, 'getBigUint64'], long: [4, 'getInt32'], ulong: [4, 'getUint32'], uint32_t: [4, 'getUint32'], int32_t: [4, 'getInt32'],
};
class Rec {
  constructor(f, st, off, block) { this.f = f; this.st = st; this.off = off; this.block = block; }
  has(k) { return this.st.fields.has(k); }
  sub(k) {                                // 구조체 안에 든 구조체
    const d = this.st.fields.get(k), st = d && this.f.byType.get(d.type);
    return st ? new Rec(this.f, st, this.off + d.off, this.block) : null;
  }
  num(k, def = 0) {
    const d = this.st.fields.get(k), r = d && !d.isPtr && READ[d.type];
    return r ? Number(this.f.dv[r[1]](this.off + d.off, true)) : def;
  }
  arr(k) {
    const d = this.st.fields.get(k), r = d && READ[d.type];
    if (!r) return null;
    const out = new Array(d.count);
    for (let i = 0; i < d.count; i++) out[i] = Number(this.f.dv[r[1]](this.off + d.off + i * r[0], true));
    return out;
  }
  str(k) { const d = this.st.fields.get(k); return d ? this.f.text(this.off + d.off, d.count) : ''; }
  addr(k) { const d = this.st.fields.get(k); return d && d.isPtr ? this.f.addr(this.off + d.off) : 0; }
  blk(k) { const a = this.addr(k); return a ? this.f.find(a, this.block) : undefined; }
  ptr(k, type) { return this.f.at(this.blk(k), 0, type); }
  list(k) {                               // ListBase 따라가기
    const lb = this.sub(k), out = [], seen = new Set();
    let r = lb && lb.ptr('first');
    while (r && !seen.has(r.off)) {
      seen.add(r.off); out.push(r);
      r = (r.has('next') ? r : r.sub(r.st.fields.keys().next().value))?.ptr('next');
    }
    return out;
  }
  ptrs(k, n) {                            // 포인터 배열
    const b = this.blk(k), out = [];
    for (let i = 0; b && i < n && (i + 1) * this.f.ptr <= b.len; i++) out.push(this.f.at(this.f.find(this.f.addr(b.off + i * this.f.ptr), b)));
    return out;
  }
  get name() { return this.has('id') ? this.sub('id').str('name').slice(2) : this.str('name'); }
}

/* ───────── 행렬 (열 우선, 블렌더와 three.js가 같다) ───────── */
const I4 = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function mul(a, b) {
  const o = new Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return o;
}
function inv(m) {                         // 아핀 역행렬
  const [a, b, c, , d, e, f, , g, h, i] = m, A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, det = a * A + b * B + c * C;
  if (!det) return I4();
  const k = 1 / det, o = [A * k, (c * h - b * i) * k, (b * f - c * e) * k, 0, B * k, (a * i - c * g) * k, (c * d - a * f) * k, 0, C * k, (b * g - a * h) * k, (a * e - b * d) * k, 0, 0, 0, 0, 1];
  for (let r = 0; r < 3; r++) o[12 + r] = -(o[r] * m[12] + o[4 + r] * m[13] + o[8 + r] * m[14]);
  return o;
}
const move = (x, y, z) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
const isSet = m => m && m[15] !== 0 && m.some((v, i) => i < 12 && v) && m.every(Number.isFinite);
function quatMat([w, x, y, z]) {
  const l = Math.hypot(w, x, y, z) || 1; w /= l; x /= l; y /= l; z /= l;
  return [1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y), 0, 2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x), 0, 2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y), 0, 0, 0, 0, 1];
}
const axisMat = (ax, t) => { const l = Math.hypot(...ax) || 1, s = Math.sin(t / 2) / l; return quatMat([Math.cos(t / 2), ax[0] * s, ax[1] * s, ax[2] * s]); };
const EULER = ['', 'XYZ', 'XZY', 'YXZ', 'YZX', 'ZXY', 'ZYX'];
function eulerMat(e, mode) {
  let m = I4();
  for (const c of EULER[mode] || 'XYZ') { const i = 'XYZ'.indexOf(c), ax = [0, 0, 0]; ax[i] = 1; m = mul(axisMat(ax, e[i]), m); }
  return m;
}

/* ───────── 메시 ─────────
   m = { co: 꼭짓점 좌표, off: 면마다 시작 위치(면 수+1), lv: 면을 이루는 꼭짓점, uv, col, mat, smooth,
         ed: 날카롭게 표시된 모서리만 [{a,b,crease,sharp}], org: 원래 꼭짓점 번호, flip: 좌우가 뒤집힌 꼭짓점 } */
class Attrs {
  constructor(mesh) {
    this.f = mesh.f; this.mesh = mesh; this.map = new Map();
    const st = mesh.sub('attribute_storage'), n = st ? st.num('dna_attributes_num') : 0, b = n && st.blk('dna_attributes');
    for (let i = 0; b && i < n; i++) {
      const a = this.f.at(b, i, 'Attribute'), nb = a && a.blk('name');
      if (!nb) continue;
      const arr = a.blk('data') && (this.f.at(a.blk('data'), 0, a.num('storage_type') ? 'AttributeSingle' : 'AttributeArray') || this.f.at(a.blk('data')));
      const db = arr && arr.blk('data');
      if (db) this.map.set(['v', 'e', 'p', 'l'][a.num('domain')] + this.f.text(nb.off, nb.len), {
        type: ['bool', 'i8', '', 'i32', '', 'f1', 'f2', 'f3', '', 'cb', 'cf'][a.num('data_type')], b: db, single: a.num('storage_type') === 1 || arr.num('is_single') === 1,
      });
    }
    for (const d of 'vepl') for (const l of this.layers(d)) {
      const type = { 10: 'f1', 11: 'i32', 17: 'cb', 47: 'cf', 48: 'f3', 49: 'f2', 50: 'bool', 45: 'i8' }[l.type];
      if (type && l.b && !this.map.has(d + l.name)) this.map.set(d + l.name, { type, b: l.b });
    }
  }
  layers(d) {
    const cd = this.mesh.sub(d + 'data'), n = cd ? cd.num('totlayer') : 0, b = n && cd.blk('layers'), out = [];
    for (let i = 0; b && i < n; i++) {
      const l = this.f.at(b, i, 'CustomDataLayer');
      if (l) out.push({ type: l.num('type'), name: l.str('name'), b: l.blk('data'), rnd: l.num('active_rnd') });
    }
    return out;
  }
  get(d, name, n) {
    const a = this.map.get(d + name);
    if (!a) return null;
    const [C, k] = { f1: [Float32Array, 1], f2: [Float32Array, 2], f3: [Float32Array, 3], cf: [Float32Array, 4], i32: [Int32Array, 1], bool: [Uint8Array, 1], i8: [Int8Array, 1], cb: [Uint8Array, 4] }[a.type] || [];
    if (!C) return null;
    const size = C.BYTES_PER_ELEMENT * k, u8 = this.f.u8;
    if (a.single) {
      const one = new C(u8.slice(a.b.off, a.b.off + size).buffer), out = new C(n * k);
      for (let i = 0; i < out.length; i++) out[i] = one[i % k];
      return out;
    }
    return a.b.len >= n * size ? new C(u8.slice(a.b.off, a.b.off + n * size).buffer) : null;
  }
}

function readMesh(me) {
  const f = me.f, dv = f.dv, V = me.num('totvert'), at = new Attrs(me);
  let P = me.num('totpoly'), L = me.num('totloop');
  // 구조체 배열에서 한 필드만 뽑아 온다
  const column = (block, type, field, n, cb) => {
    const st = f.byType.get(type), d = st && st.fields.get(field), r = d && READ[d.type];
    if (!block || !r || block.len < n * st.size) return false;
    for (let i = 0, o = block.off + d.off; i < n; i++, o += st.size) cb(i, o);
    return true;
  };
  let co = at.get('v', 'position', V);
  if (!co) {
    co = new Float32Array(V * 3);
    const b = me.blk('mvert') || at.layers('v').find(l => l.type === 0)?.b;
    if (!column(b, 'MVert', 'co', V, (i, o) => { for (let k = 0; k < 3; k++) co[i * 3 + k] = dv.getFloat32(o + k * 4, true); })) return null;
  }
  const m = { co, off: null, lv: null, uv: null, col: null, mat: null, smooth: null, ed: [], org: null, flip: null, thresh: null };

  if (!P && me.num('totface') && me.blk('mface')) {        // 2.62까지: 삼각형과 사각형만
    P = me.num('totface');
    const st = f.byType.get('MFace'), F = k => st.fields.get(k).off, mf = me.blk('mface'), ts = f.byType.get('MTFace');
    const tb = me.blk('mtface') || (at.mesh.has('fdata') && at.layers('f').find(l => l.type === 5)?.b);
    const uvs = tb && ts && tb.len >= P * ts.size;
    m.off = new Int32Array(P + 1); m.mat = new Int32Array(P); m.smooth = new Uint8Array(P);
    const lv = [], uv = [];
    for (let i = 0; i < P; i++) {
      const o = mf.off + i * st.size, q = ['v1', 'v2', 'v3', 'v4'].map(k => dv.getUint32(o + F(k), true)), n = q[3] ? 4 : 3;
      for (let k = 0; k < n; k++) {
        lv.push(q[k]);
        if (uvs) { const u = tb.off + i * ts.size + ts.fields.get('uv').off + k * 8; uv.push(dv.getFloat32(u, true), dv.getFloat32(u + 4, true)); }
      }
      m.off[i + 1] = lv.length;
      m.mat[i] = READ[st.fields.get('mat_nr').type][0] === 1 ? dv.getUint8(o + F('mat_nr')) : dv.getInt16(o + F('mat_nr'), true);
      m.smooth[i] = dv.getUint8(o + F('flag')) & 1;
    }
    m.lv = Int32Array.from(lv);
    if (uvs) m.uv = Float32Array.from(uv);
  } else {
    if (!P || !L) return null;
    m.off = new Int32Array(P + 1); m.mat = new Int32Array(P); m.smooth = new Uint8Array(P).fill(1);
    const ob = me.blk('poly_offset_indices'), pb = me.blk('mpoly') || at.layers('p').find(l => l.type === 25)?.b, lb = me.blk('mloop') || at.layers('l').find(l => l.type === 26)?.b;
    if (ob && ob.len >= (P + 1) * 4) for (let i = 0; i <= P; i++) m.off[i] = dv.getInt32(ob.off + i * 4, true);
    else {
      if (!column(pb, 'MPoly', 'totloop', P, (i, o) => { m.off[i + 1] = m.off[i] + dv.getInt32(o, true); })) return null;
    }
    if (pb && f.byType.get('MPoly')?.fields.has('mat_nr')) {
      column(pb, 'MPoly', 'mat_nr', P, (i, o) => { m.mat[i] = dv.getInt16(o, true); });
      column(pb, 'MPoly', 'flag', P, (i, o) => { m.smooth[i] = dv.getUint8(o) & 1; });
    }
    m.lv = at.get('l', '.corner_vert', L);
    if (!m.lv) {
      m.lv = new Int32Array(L);
      if (!column(lb, 'MLoop', 'v', L, (i, o) => { m.lv[i] = dv.getInt32(o, true); })) return null;
    }
    const mi = at.get('p', 'material_index', P), sf = at.get('p', 'sharp_face', P);
    if (mi) m.mat = Int32Array.from(mi);
    if (sf) for (let i = 0; i < P; i++) m.smooth[i] = sf[i] ? 0 : 1;

    // UV: 렌더에 쓰는 것 우선
    const nameOf = k => { const b = me.blk(k); return b ? f.text(b.off, b.len) : ''; };
    const lay = at.layers('l'), old = lay.filter(l => l.type === 16 && l.b), f2 = [...at.map].filter(([k, a]) => k[0] === 'l' && a.type === 'f2').map(([k]) => k.slice(1));
    const own = lay.filter(l => l.type === 49), pick = nameOf('default_uv_map_attribute') || nameOf('active_uv_map_attribute') || own[own[0]?.rnd]?.name;
    const readUv = name => {
      const b = old.find(l => l.name === name)?.b;
      if (!b) return at.get('l', name, L);
      const uv = new Float32Array(L * 2);
      return column(b, 'MLoopUV', 'uv', L, (i, o) => { uv[i * 2] = dv.getFloat32(o, true); uv[i * 2 + 1] = dv.getFloat32(o + 4, true); }) ? uv : null;
    };
    const def = f2.includes(pick) ? pick : f2[0] ?? (old[old[0]?.rnd] || old[0])?.name;
    if (def !== undefined) m.uv = readUv(def);
    m.uvNamed = name => (name && name !== def && (f2.includes(name) || old.some(l => l.name === name)) ? readUv(name) : null);
    // 꼭짓점 색: 재질이 쓸 때만 화면에 나온다
    const cname = nameOf('default_color_attribute') || nameOf('active_color_attribute') || [...at.map].find(([k, a]) => (k[0] === 'l' || k[0] === 'v') && (a.type === 'cb' || a.type === 'cf') && k[1] !== '.')?.[0].slice(1);
    if (cname) {
      const cl = at.get('l', cname, L), cv = !cl && at.get('v', cname, V), c = cl || cv;
      if (c && c.length === (cl ? L : V) * 4) {
        const lin = c instanceof Uint8Array ? v => { v /= 255; return v < .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; } : v => v;
        m.col = new Float32Array(L * 3);
        for (let i = 0; i < L; i++) for (let k = 0; k < 3; k++) m.col[i * 3 + k] = lin(c[(cl ? i : m.lv[i]) * 4 + k]);
      }
    }
  }
  // 날카로운 모서리(주름, sharp 표시)
  const E = me.num('totedge'), eb = me.blk('medge') || at.layers('e').find(l => l.type === 3)?.b, es = f.byType.get('MEdge');
  const ev = at.map.get('e.edge_verts'), evB = ev?.b || at.layers('e').find(l => l.name === '.edge_verts')?.b;
  const cr = at.get('e', 'crease_edge', E), sh = at.get('e', 'sharp_edge', E), crl = !cr && at.layers('e').find(l => l.type === 30)?.b;
  const oldEdge = eb && es && eb.len >= E * es.size, newEdge = evB && evB.len >= E * 8;
  if (oldEdge || newEdge) for (let i = 0; i < E; i++) {
    let a, b, crease = cr ? cr[i] : crl ? dv.getFloat32(crl.off + i * 4, true) : 0, sharp = sh ? sh[i] : 0;
    if (oldEdge) {
      const o = eb.off + i * es.size;
      if (!crease && es.fields.has('crease')) crease = dv.getUint8(o + es.fields.get('crease').off) / 255;
      if (!sharp && es.fields.has('flag')) sharp = dv.getUint16(o + es.fields.get('flag').off, true) & 512;
      if (!crease && !sharp) continue;
      a = dv.getUint32(o + es.fields.get('v1').off, true); b = dv.getUint32(o + es.fields.get('v2').off, true);
    } else {
      if (!crease && !sharp) continue;
      a = dv.getInt32(evB.off + i * 8, true); b = dv.getInt32(evB.off + i * 8 + 4, true);
    }
    m.ed.push({ a, b, crease: crease * crease * 10, sharp: !!sharp });
  }
  for (let i = 0; i < m.lv.length; i++) if (m.lv[i] < 0 || m.lv[i] >= V) return null;
  if (f.version < 401 && me.num('flag') & 32) m.thresh = me.num('smoothresh') > 3.2 ? me.num('smoothresh') * Math.PI / 180 : me.num('smoothresh');
  return m;
}

// 꼭짓점 그룹 하나의 가중치
function groupWeights(me, group, n) {
  const f = me.f, db = me.blk('dvert') || new Attrs(me).layers('v').find(l => l.type === 2)?.b, st = f.byType.get('MDeformVert'), ws = f.byType.get('MDeformWeight'), out = new Float32Array(n);
  if (db && st && ws && db.len >= n * st.size) for (let i = 0; i < n; i++) {
    const o = db.off + i * st.size, c = f.dv.getInt32(o + st.fields.get('totweight').off, true), w = c && f.find(f.addr(o + st.fields.get('dw').off), db);
    for (let k = 0; w && k < c && (k + 1) * ws.size <= w.len; k++) if (f.dv.getInt32(w.off + k * ws.size + ws.fields.get('def_nr').off, true) === group) out[i] = f.dv.getFloat32(w.off + k * ws.size + ws.fields.get('weight').off, true);
  }
  return out;
}
// 셰이프 키 목록. m.co는 기본 모양(Basis)으로 두고, delta()가 키를 1로 올렸을 때 꼭짓점이 움직이는 양을 준다.
function shapeKeys(m, me, ob) {
  const key = me.ptr('key');
  if (!key || !key.num('type')) return [];
  const blocks = key.list('block'), base = key.ptr('refkey') || blocks[0], n = m.co.length / 3;
  const data = k => { const b = k && k.blk('data'); return b && b.len >= n * 12 ? new Float32Array(k.f.u8.slice(b.off, b.off + n * 12).buffer) : null; };
  const ref = data(base);
  if (!ref) return [];
  m.co = ref;
  return blocks.filter(k => k.off !== base.off).map(k => {
    const min = k.num('slidermin'), max = k.num('slidermax', 1);
    return {
      name: k.str('name') || '키', min: min < max ? min : 0, max: min < max ? max : 1, value: k.num('flag') & 1 ? 0 : k.num('curval'),
      delta() {
        const d = data(k), r = data(blocks[k.num('relative')]) || ref, vg = k.str('vgroup');
        if (!d) return null;
        const gi = vg ? ob.list('defbase').concat(me.list('vertex_group_names')).findIndex(g => g.str('name') === vg) : -1, w = gi >= 0 ? groupWeights(me, gi, n) : null;
        for (let i = 0; i < d.length; i++) d[i] = (d[i] - r[i]) * (w ? w[i / 3 | 0] : 1);
        return d;
      },
    };
  });
}

/* ───────── 모서리 표: 꼭짓점 쌍 → 번호 ───────── */
class EdgeMap {
  constructor(m) {
    const L = m.lv.length; let cap = 16;
    while (cap < L * 2) cap *= 2;
    this.mask = cap - 1; this.key = new Float64Array(cap).fill(-1); this.val = new Int32Array(cap); this.V = m.co.length / 3;
    this.a = new Int32Array(L); this.b = new Int32Array(L); this.of = new Int32Array(L); this.n = 0;   // of: 면 모서리 → 번호
    this.f1 = new Int32Array(L).fill(-1); this.f2 = new Int32Array(L).fill(-1); this.cnt = new Uint8Array(L);
    for (let p = 0; p + 1 < m.off.length; p++) for (let i = m.off[p]; i < m.off[p + 1]; i++) {
      const e = this.find(m.lv[i], m.lv[i + 1 < m.off[p + 1] ? i + 1 : m.off[p]], true);
      this.of[i] = e;
      if (this.cnt[e] === 0) this.f1[e] = i; else if (this.cnt[e] === 1) this.f2[e] = i;   // 이 모서리를 쓰는 면 모서리 둘
      if (this.cnt[e] < 3) this.cnt[e]++;
    }
  }
  find(a, b, add) {
    if (a > b) { const t = a; a = b; b = t; }
    const k = a * this.V + b;
    let h = (Math.imul(a, 73856093) ^ Math.imul(b, 19349663)) & this.mask;
    while (this.key[h] !== -1) { if (this.key[h] === k) return this.val[h]; h = (h + 1) & this.mask; }
    if (!add) return -1;
    this.key[h] = k; this.a[this.n] = a; this.b[this.n] = b;
    return this.val[h] = this.n++;
  }
}
function faceNormals(m) {
  const P = m.off.length - 1, n = new Float32Array(P * 3), { co, lv, off } = m;
  for (let p = 0; p < P; p++) {
    let x = 0, y = 0, z = 0;
    for (let i = off[p], j = off[p + 1] - 1; i < off[p + 1]; j = i++) {
      const a = lv[j] * 3, b = lv[i] * 3;
      x += (co[a + 1] - co[b + 1]) * (co[a + 2] + co[b + 2]); y += (co[a + 2] - co[b + 2]) * (co[a] + co[b]); z += (co[a] - co[b]) * (co[a + 1] + co[b + 1]);
    }
    const l = Math.hypot(x, y, z) || 1;
    n[p * 3] = x / l; n[p * 3 + 1] = y / l; n[p * 3 + 2] = z / l;
  }
  return n;
}
function cornerAngle(co, a, b, c) {       // b에서의 각도
  const x = co[a] - co[b], y = co[a + 1] - co[b + 1], z = co[a + 2] - co[b + 2], u = co[c] - co[b], v = co[c + 1] - co[b + 1], w = co[c + 2] - co[b + 2];
  const l = Math.hypot(x, y, z) * Math.hypot(u, v, w);
  return l ? Math.acos(Math.max(-1, Math.min(1, (x * u + y * v + z * w) / l))) : 0;
}

/* ───────── 모디파이어 ───────── */
// 면을 추려 이어 붙인다. parts: [{co, map(꼭짓점 번호 바꾸기), rev, uvFn, flip}]
function join(m, co, parts, org, flip) {
  const P = m.off.length - 1, L = m.lv.length, n = parts.length;
  const o = { ...m, co, off: new Int32Array(P * n + 1), lv: new Int32Array(L * n), mat: new Int32Array(P * n), smooth: new Uint8Array(P * n), uv: m.uv && new Float32Array(L * n * 2), col: m.col && new Float32Array(L * n * 3), ed: [], org, flip };
  let p = 0, l = 0;
  for (const t of parts) {
    for (let i = 0; i < P; i++) {
      const s = m.off[i], e = m.off[i + 1], start = l;
      if (t.skip && t.skip(s, e)) continue;
      for (let k = 0; k < e - s; k++) {
        const q = t.rev ? e - 1 - k : s + k, v = t.map(m.lv[q]);
        if (l > start && o.lv[l - 1] === v) continue;
        o.lv[l] = v;
        if (o.uv) { const u = m.uv[q * 2], w = m.uv[q * 2 + 1]; o.uv[l * 2] = t.u ? 1 - u : u; o.uv[l * 2 + 1] = t.v ? 1 - w : w; }
        if (o.col) for (let c = 0; c < 3; c++) o.col[l * 3 + c] = m.col[q * 3 + c];
        l++;
      }
      if (l - start < 3) { l = start; continue; }
      o.mat[p] = m.mat[i]; o.smooth[p] = m.smooth[i]; o.off[++p] = l;
    }
    for (const e of m.ed) o.ed.push({ ...e, a: t.map(e.a), b: t.map(e.b) });
  }
  o.off = o.off.slice(0, p + 1); o.lv = o.lv.slice(0, l); o.mat = o.mat.slice(0, p); o.smooth = o.smooth.slice(0, p);
  if (o.uv) o.uv = o.uv.slice(0, l * 2);
  if (o.col) o.col = o.col.slice(0, l * 3);
  return o;
}
function apply(t, c, i, out, o) { const x = c[i], y = c[i + 1], z = c[i + 2]; for (let k = 0; k < 3; k++) out[o + k] = t[k] * x + t[4 + k] * y + t[8 + k] * z + t[12 + k]; }

function mirror(m, md, world, ctx) {
  const flag = md.num('flag'), tol = md.num('tolerance') || .001, mob = md.ptr('mirror_ob');
  const to = mob ? mul(inv(ctx.world(mob)), world) : I4(), from = mob ? inv(to) : I4();
  const axes = flag & 56 ? flag >> 3 & 7 : 1 << md.num('axis');      // 아주 옛날 파일은 axis만 있다
  for (let ax = 0; ax < 3; ax++) if (axes >> ax & 1) {
    const V = m.co.length / 3, S = I4(); S[ax * 5] = -1;
    const T = mul(from, mul(S, to)), co = new Float32Array(V * 6), tmp = [0, 0, 0], map = new Int32Array(V);
    let skip = null, side = null;
    co.set(m.co);
    if (flag >> 8 + ax & 1) {              // 반쪽 잘라내기: 넘어간 꼭짓점은 거울 면으로 붙인다
      const sign = flag >> 11 + ax & 1 ? -1 : 1;
      side = ctx.keep(() => Float32Array.from({ length: V }, (_, i) => { apply(to, co, i * 3, tmp, 0); return tmp[ax] * sign; }));
      for (let i = 0; i < V; i++) {
        apply(to, co, i * 3, tmp, 0);
        if (side[i] < 0) { tmp[ax] = 0; apply(from, tmp, 0, co, i * 3); }
      }
      skip = (s, e) => { for (let i = s; i < e; i++) if (side[m.lv[i]] > tol) return false; return true; };
    }
    for (let i = 0; i < V; i++) apply(T, co, i * 3, co, (V + i) * 3);
    const near = ctx.keep(() => Uint8Array.from({ length: V }, (_, i) => { const a = i * 3, b = (V + i) * 3; return !(flag & 128) && Math.hypot(co[a] - co[b], co[a + 1] - co[b + 1], co[a + 2] - co[b + 2]) < tol; }));
    for (let i = 0; i < V; i++) {
      const a = i * 3, b = (V + i) * 3;
      if (near[i]) {
        for (let k = 0; k < 3; k++) co[a + k] = co[b + k] = (co[a + k] + co[b + k]) / 2;
        map[i] = i;
      } else map[i] = V + i;
    }
    const org = m.org || Int32Array.from({ length: V }, (_, i) => i), flip = m.flip || new Uint8Array(V), o2 = new Int32Array(V * 2), f2 = new Uint8Array(V * 2);
    o2.set(org); o2.set(org, V); f2.set(flip);
    for (let i = 0; i < V; i++) f2[V + i] = flag & 64 ? flip[i] ^ 1 : flip[i];
    m = join(m, co, [{ map: i => i, skip }, { map: i => map[i], rev: true, u: flag & 2, v: flag & 4, skip }], o2, f2);
  }
  return m;
}
function array(m, md, world, ctx) {
  const V = m.co.length / 3, type = md.num('offset_type'), lo = [1e30, 1e30, 1e30], hi = [-1e30, -1e30, -1e30];
  for (let i = 0; i < m.co.length; i++) { const k = i % 3; lo[k] = Math.min(lo[k], m.co[i]); hi[k] = Math.max(hi[k], m.co[i]); }
  let step = [0, 0, 0];
  if (type & 1) step = step.map((v, k) => v + md.arr('offset')[k]);
  if (type & 2) step = step.map((v, k) => v + md.arr('scale')[k] * (hi[k] - lo[k]));
  let T = move(...step);
  const oo = type & 4 && md.ptr('offset_ob');
  if (oo) T = mul(T, mul(inv(world), ctx.world(oo)));
  let n = md.num('count', 1);
  const fit = md.num('fit_type'), len = Math.hypot(...step);
  if (fit === 1 && len > 1e-6) n = Math.floor((md.num('length') + 1e-6) / len) + 1;
  if (fit === 2) { ctx.skip('Array(커브 길이)'); return m; }
  n = Math.max(1, Math.min(n, Math.floor(ctx.room() / m.lv.length) || 1));
  const co = new Float32Array(V * 3 * n), parts = [], org = new Int32Array(V * n), flip = new Uint8Array(V * n);
  let M = I4();
  for (let c = 0; c < n; c++) {
    for (let i = 0; i < V; i++) { apply(M, m.co, i * 3, co, (c * V + i) * 3); org[c * V + i] = m.org ? m.org[i] : i; flip[c * V + i] = m.flip ? m.flip[i] : 0; }
    parts.push({ map: i => c * V + i });
    M = mul(M, T);
  }
  return join(m, co, parts, org, flip);
}
function solidify(m, md) {
  const V = m.co.length / 3, fn = faceNormals(m), vn = new Float32Array(V * 3), { off, lv } = m, flag = md.num('flag');
  for (let p = 0; p < off.length - 1; p++) for (let i = off[p], n = off[p + 1] - off[p], k = 0; k < n; k++) {
    const v = lv[i + k] * 3, w = cornerAngle(m.co, lv[i + (k + n - 1) % n] * 3, v, lv[i + (k + 1) % n] * 3);
    for (let c = 0; c < 3; c++) vn[v + c] += fn[p * 3 + c] * w;
  }
  const scale = new Float32Array(V).fill(1);
  for (let v = 0; v < V; v++) { const l = Math.hypot(vn[v * 3], vn[v * 3 + 1], vn[v * 3 + 2]) || 1; for (let c = 0; c < 3; c++) vn[v * 3 + c] /= l; }
  if (flag & 2) {                          // 두께 고르게
    const sum = new Float32Array(V), cnt = new Float32Array(V);
    for (let p = 0; p < off.length - 1; p++) for (let i = off[p]; i < off[p + 1]; i++) { const v = lv[i]; sum[v] += Math.abs(vn[v * 3] * fn[p * 3] + vn[v * 3 + 1] * fn[p * 3 + 1] + vn[v * 3 + 2] * fn[p * 3 + 2]); cnt[v]++; }
    for (let v = 0; v < V; v++) if (sum[v]) scale[v] = Math.min(4, cnt[v] / sum[v]);
  }
  const t = md.num('offset'), a = -(((1 - md.num('offset_fac')) * .5) * t), b = t + a, co = new Float32Array(V * 6);
  for (let i = 0; i < V * 3; i++) { const s = scale[i / 3 | 0]; co[i] = m.co[i] + vn[i] * b * s; co[V * 3 + i] = m.co[i] + vn[i] * a * s; }
  const org = new Int32Array(V * 2), flip = new Uint8Array(V * 2);
  for (let i = 0; i < V * 2; i++) { org[i] = m.org ? m.org[i % V] : i % V; flip[i] = m.flip ? m.flip[i % V] : 0; }
  const outer = { map: i => i, rev: t < 0 }, inner = { map: i => V + i, rev: t >= 0 };
  const o = join(m, co, flag & 32 ? [outer] : [outer, inner], org, flip);
  if (flag & 1) {                          // 가장자리 막기
    const E = new EdgeMap(m), lvx = [], uvx = [], colx = [], mat = [], sm = [], offx = [], base = o.lv.length;
    for (let p = 0; p < off.length - 1; p++) for (let i = off[p]; i < off[p + 1]; i++) if (E.cnt[E.of[i]] === 1) {
      const j = i + 1 < off[p + 1] ? i + 1 : off[p], x = lv[i], y = lv[j], q = [y, x, V + x, V + y], c = [j, i, i, j];
      if (t < 0) { q.reverse(); c.reverse(); }
      lvx.push(...q);
      for (const k of c) { if (m.uv) uvx.push(m.uv[k * 2], m.uv[k * 2 + 1]); if (m.col) colx.push(m.col[k * 3], m.col[k * 3 + 1], m.col[k * 3 + 2]); }
      mat.push(m.mat[p] + md.num('mat_ofs_rim')); sm.push(m.smooth[p]); offx.push(base + lvx.length);
    }
    const cat = (A, B) => { const r = new A.constructor(A.length + B.length); r.set(A); r.set(B, A.length); return r; };
    o.lv = cat(o.lv, lvx); o.off = cat(o.off, offx); o.mat = cat(o.mat, mat); o.smooth = cat(o.smooth, sm);
    if (o.uv) o.uv = cat(o.uv, uvx);
    if (o.col) o.col = cat(o.col, colx);
  }
  return o;
}
function subdivide(m, simple) {            // 캣멀-클라크 한 단계
  const E = new EdgeMap(m), V = m.co.length / 3, P = m.off.length - 1, L = m.lv.length, n = E.n, { co, off, lv } = m;
  const out = new Float32Array((V + n + P) * 3), FP = (V + n) * 3, crease = new Float32Array(n), sharp = new Uint8Array(n);
  for (const e of m.ed) { const i = E.find(e.a, e.b); if (i >= 0) { crease[i] = Math.max(crease[i], e.crease); if (e.sharp) sharp[i] = 1; } }
  for (let e = 0; e < n; e++) if (E.cnt[e] !== 2) crease[e] = 99;
  for (let p = 0; p < P; p++) { const c = off[p + 1] - off[p]; for (let i = off[p]; i < off[p + 1]; i++) for (let k = 0; k < 3; k++) out[FP + p * 3 + k] += co[lv[i] * 3 + k] / c; }
  const fsum = new Float32Array(n * 3), vf = new Float32Array(V * 3), ve = new Float32Array(V * 3), nf = new Uint16Array(V), ne = new Uint16Array(V), nc = new Uint8Array(V), vc = new Float32Array(V * 3), vs = new Float32Array(V);
  for (let p = 0; p < P; p++) for (let i = off[p]; i < off[p + 1]; i++) {
    const v = lv[i], e = E.of[i]; nf[v]++;
    for (let k = 0; k < 3; k++) { fsum[e * 3 + k] += out[FP + p * 3 + k]; vf[v * 3 + k] += out[FP + p * 3 + k]; }
  }
  for (let e = 0; e < n; e++) {
    const a = E.a[e], b = E.b[e], s = Math.min(1, crease[e]);
    ne[a]++; ne[b]++;
    if (crease[e] > 0) { nc[a]++; nc[b]++; vs[a] += crease[e]; vs[b] += crease[e]; }
    for (let k = 0; k < 3; k++) {
      const x = co[a * 3 + k], y = co[b * 3 + k], mid = (x + y) / 2;
      ve[a * 3 + k] += mid; ve[b * 3 + k] += mid;
      if (crease[e] > 0) { vc[a * 3 + k] += y; vc[b * 3 + k] += x; }
      out[(V + e) * 3 + k] = simple || E.cnt[e] !== 2 ? mid : mid * s + (1 - s) * (x + y + fsum[e * 3 + k]) / 4;
    }
  }
  for (let v = 0; v < V; v++) for (let k = 0; k < 3; k++) {
    const i = v * 3 + k, c = co[i], N = ne[v];
    let r = c;
    if (!simple && nf[v]) {
      const smooth = (vf[i] / nf[v] + 2 * ve[i] / N + (N - 3) * c) / N, s = nc[v] ? Math.min(1, vs[v] / nc[v]) : 0;
      const hard = nc[v] === 2 && nf[v] > 1 ? (6 * c + vc[i]) / 8 : nc[v] >= 2 ? c : smooth;
      r = nc[v] < 2 ? smooth : hard * s + smooth * (1 - s);
    }
    out[i] = r;
  }
  const o = { ...m, co: out, off: new Int32Array(L + 1), lv: new Int32Array(L * 4), mat: new Int32Array(L), smooth: new Uint8Array(L), ed: [], org: null, flip: null };
  for (const [key, w] of [['uv', 2], ['col', 3]]) if (m[key]) {
    const s = m[key], d = o[key] = new Float32Array(L * 4 * w), mid = [0, 0, 0];
    for (let p = 0; p < P; p++) {
      const a = off[p], c = off[p + 1] - a;
      for (let k = 0; k < w; k++) { mid[k] = 0; for (let i = 0; i < c; i++) mid[k] += s[(a + i) * w + k] / c; }
      for (let i = 0; i < c; i++) { const q = a + i, nx = a + (i + 1) % c, pv = a + (i + c - 1) % c; for (let k = 0; k < w; k++) { const x = s[q * w + k]; d[(q * 4) * w + k] = x; d[(q * 4 + 1) * w + k] = (x + s[nx * w + k]) / 2; d[(q * 4 + 2) * w + k] = mid[k]; d[(q * 4 + 3) * w + k] = (x + s[pv * w + k]) / 2; } }
    }
  }
  for (let p = 0; p < P; p++) for (let i = off[p]; i < off[p + 1]; i++) {
    const pv = i > off[p] ? i - 1 : off[p + 1] - 1;
    o.lv[i * 4] = lv[i]; o.lv[i * 4 + 1] = V + E.of[i]; o.lv[i * 4 + 2] = V + n + p; o.lv[i * 4 + 3] = V + E.of[pv];
    o.off[i + 1] = i * 4 + 4; o.mat[i] = m.mat[p]; o.smooth[i] = m.smooth[p];
  }
  for (let e = 0; e < n; e++) if (E.cnt[e] === 2 && (sharp[e] || crease[e] > 1)) for (const v of [E.a[e], E.b[e]]) o.ed.push({ a: v, b: V + e, crease: Math.max(0, crease[e] - 1), sharp: !!sharp[e] });
  return o;
}
function limitSurface(m) {                  // 끝없이 나눴을 때 닿는 곡면으로 꼭짓점을 옮긴다 (블렌더와 같은 크기가 된다)
  const E = new EdgeMap(m), V = m.co.length / 3, { co, off, lv } = m, sum = new Float32Array(V * 3), cs = new Float32Array(V * 3), n = new Uint16Array(V), nc = new Uint8Array(V), hard = new Uint8Array(E.n);
  for (const e of m.ed) if (e.crease >= 1) { const i = E.find(e.a, e.b); if (i >= 0) hard[i] = 1; }
  for (let e = 0; e < E.n; e++) {
    const a = E.a[e], b = E.b[e], h = hard[e] || E.cnt[e] !== 2;
    n[a]++; n[b]++; if (h) { nc[a]++; nc[b]++; }
    for (let k = 0; k < 3; k++) { const x = co[a * 3 + k], y = co[b * 3 + k]; sum[a * 3 + k] += 4 * y; sum[b * 3 + k] += 4 * x; if (h) { cs[a * 3 + k] += y; cs[b * 3 + k] += x; } }
  }
  for (let p = 0; p < off.length - 1; p++) for (let i = 0, s = off[p]; i < 4; i++) for (let k = 0; k < 3; k++) sum[lv[s + i] * 3 + k] += co[lv[s + (i + 2) % 4] * 3 + k];
  const out = new Float32Array(co);
  for (let v = 0; v < V; v++) if (n[v] && nc[v] <= 2) for (let i = v * 3; i < v * 3 + 3; i++) out[i] = nc[v] === 2 ? (4 * co[i] + cs[i]) / 6 : (n[v] * n[v] * co[i] + sum[i]) / (n[v] * (n[v] + 5));
  m.co = out;
}
function armature(m, md, ob, me, world, ctx) {
  const arm = md.ptr('object'), pose = arm && arm.ptr('pose');
  if (!pose || !(md.num('deformflag') & 1)) return;
  const f = me.f, chans = new Map(), defb = ob.list('defbase').concat(me.list('vertex_group_names')).map(d => d.str('name'));
  const to = mul(inv(ctx.world(arm)), world), back = inv(to);
  for (const c of pose.list('chanbase')) { const t = c.arr('chan_mat'); if (isSet(t)) chans.set(c.str('name'), mul(back, mul(t, to))); }
  const db = me.blk('dvert') || new Attrs(me).layers('v').find(l => l.type === 2)?.b, st = f.byType.get('MDeformVert'), ws = f.byType.get('MDeformWeight');
  if (!db || !chans.size || !st || !ws) return;
  const swap = s => s.replace(/(^|[._\- ])(l|r|left|right)(?=$|\.\d+$)/i, (_, a, w) => a + ({ l: 'r', r: 'l', left: 'right', right: 'left', L: 'R', R: 'L', Left: 'Right', Right: 'Left', LEFT: 'RIGHT', RIGHT: 'LEFT' }[w] || w));
  const mats = defb.map(n => chans.get(n)), flipped = defb.map(n => chans.get(swap(n))), V = m.co.length / 3, tmp = [0, 0, 0];
  for (let i = 0; i < V; i++) {
    const s = m.org ? m.org[i] : i, o = db.off + s * st.size;
    if (o + st.size > db.off + db.len) continue;
    const n = f.dv.getInt32(o + st.fields.get('totweight').off, true), w = n && f.find(f.addr(o + st.fields.get('dw').off), db);
    if (!w) continue;
    let sum = 0, x = 0, y = 0, z = 0;
    for (let k = 0; k < n && (k + 1) * ws.size <= w.len; k++) {
      const g = f.dv.getInt32(w.off + k * ws.size + ws.fields.get('def_nr').off, true), v = f.dv.getFloat32(w.off + k * ws.size + ws.fields.get('weight').off, true);
      const M = (m.flip && m.flip[i] ? flipped : mats)[g];
      if (!M || !(v > 0)) continue;
      apply(M, m.co, i * 3, tmp, 0); sum += v; x += tmp[0] * v; y += tmp[1] * v; z += tmp[2] * v;
    }
    if (sum > 0) { m.co[i * 3] = x / sum; m.co[i * 3 + 1] = y / sum; m.co[i * 3 + 2] = z / sum; }
  }
}
const QUIET = /^(WeightedNormal|NormalEdit|Triangulate|Collision|Surface|DataTransfer|UVProject|UVWarp|WeightVG|Smoke|Particle(System)?|CorrectiveSmooth|Fluid|Hook)/;
function modifiers(m, ob, me, world, ctx) {
  let list = ob.list('modifiers').map(r => ({ r, type: r.st.name.replace('ModifierData', '') })).filter(x => (x.r.sub('modifier') || x.r).num('mode') & 1);
  // 뼈대 변형은 원래 꼭짓점의 가중치가 필요하므로 면을 나누기 전에 한다
  const cut = list.findIndex(x => x.type === 'Subsurf');
  if (cut >= 0) list = [...list.slice(0, cut), ...list.slice(cut).filter(x => x.type === 'Armature'), ...list.slice(cut).filter(x => x.type !== 'Armature')];
  for (const { r, type } of list) {
    if (type === 'Mirror') m = mirror(m, r, world, ctx);
    else if (type === 'Array') m = array(m, r, world, ctx);
    else if (type === 'Solidify' && !r.num('mode')) m = solidify(m, r);
    else if (type === 'Armature') armature(m, r, ob, me, world, ctx);
    else if (type === 'Subsurf') {
      let divided = false;
      for (let i = 0; i < r.num('levels'); i++) { if (m.lv.length * 4 > ctx.room()) { ctx.lowered = true; break; } m = subdivide(m, r.num('subdivType') === 1); if (i === 0) divided = true; }
      if (divided && r.num('subdivType') !== 1) limitSurface(m);
    } else if (type === 'EdgeSplit') m.thresh = r.num('flags') & 2 ? r.num('split_angle') : Math.PI;
    else if (type === 'Nodes' && /smooth by angle|auto smooth/i.test(r.ptr('node_group')?.name || '')) {
      m.thresh = Math.PI / 6;
      for (const p of r.sub('settings')?.ptr('properties')?.sub('data')?.list('group') || []) if (p.num('type') === 2) { const d = p.sub('data'); m.thresh = r.f.dv.getFloat32(d.off + d.st.fields.get('val').off, true); break; }
    } else if (!QUIET.test(type)) ctx.skip(type === 'Nodes' ? 'Geometry Nodes' : type);
  }
  return m;
}

/* ───────── 커브: 두께가 있는 것만 관으로 만든다 ───────── */
function nurbPoints(nu) {
  const f = nu.f, type = nu.num('type') & 7, U = nu.num('pntsu'), cyc = nu.num('flagu') & 1, res = Math.max(1, nu.num('resolu')), pts = [];
  if (nu.num('pntsv') > 1) return null;
  if (type === 1) {
    const b = nu.blk('bezt'), t = []; if (!b) return null;
    for (let i = 0; i < U; i++) { const r = f.at(b, i, 'BezTriple'); if (!r) return null; t.push({ v: r.arr('vec'), r: r.num('radius', 1) }); }
    for (let i = 0; i < (cyc ? U : U - 1); i++) {
      const a = t[i], c = t[(i + 1) % U];
      for (let s = 0; s < res; s++) {
        const x = s / res, y = 1 - x, w = [y * y * y, 3 * y * y * x, 3 * y * x * x, x * x * x];
        pts.push([0, 1, 2].map(k => w[0] * a.v[3 + k] + w[1] * a.v[6 + k] + w[2] * c.v[k] + w[3] * c.v[3 + k]).concat(a.r * y + c.r * x));
      }
    }
    if (!cyc) pts.push([...t[U - 1].v.slice(3, 6), t[U - 1].r]);
  } else {
    const b = nu.blk('bp'), q = []; if (!b) return null;
    for (let i = 0; i < U; i++) { const r = f.at(b, i, 'BPoint'); if (!r) return null; q.push([...r.arr('vec'), r.num('radius', 1)]); }
    if (type !== 4) return { pts: q.map(p => [p[0], p[1], p[2], p[4]]), cyc };
    const K = Math.min(nu.num('orderu'), U), c = cyc ? q.concat(q.slice(0, K - 1)) : q, n = c.length, end = !cyc && nu.num('flagu') & 2;
    if (K < 2) return null;
    const knot = Array.from({ length: n + K }, (_, i) => end ? Math.max(0, Math.min(n - K + 1, i - K + 1)) : i), t0 = knot[K - 1], t1 = knot[n], N = res * (cyc ? U : U - 1);
    for (let s = 0; s < N + (cyc ? 0 : 1); s++) {
      const t = Math.min(t0 + (t1 - t0) * s / N, t1 - 1e-6);
      let k = K - 1; while (k < n - 1 && t >= knot[k + 1]) k++;
      const d = []; for (let j = 0; j < K; j++) { const p = c[k - K + 1 + j]; d.push([p[0] * p[3], p[1] * p[3], p[2] * p[3], p[3], p[4]]); }
      for (let r = 1; r < K; r++) for (let j = K - 1; j >= r; j--) { const i = k - K + 1 + j, den = knot[i + K - r] - knot[i], a = den ? (t - knot[i]) / den : 0; d[j] = d[j].map((v, x) => v * a + d[j - 1][x] * (1 - a)); }
      const e = d[K - 1]; pts.push([e[0] / e[3], e[1] / e[3], e[2] / e[3], e[4]]);
    }
  }
  return { pts, cyc };
}
function curveMesh(cu, ctx) {
  const depth = cu.num('ext2'), ext = cu.num('ext1'), co = [], lv = [], off = [0], mat = [], n3 = a => { const l = Math.hypot(...a) || 1; return a.map(v => v / l); };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  if (cu.ptr('bevobj')) ctx.skip('커브 단면 모양');
  if (!(cu.num('flag') & 1) && cu.num('flag') & 6) ctx.skip('커브 안쪽 채우기');
  if (!depth && !ext) return null;
  const prof = [], S = depth ? 4 + 2 * cu.num('bevresol') : 0;       // 단면: [옆, 위]
  if (depth) for (let i = 0; i < S; i++) { const a = 2 * Math.PI * (i + (ext ? .5 : 0)) / S; prof.push([Math.cos(a) * depth, Math.sin(a) * depth + Math.sign(Math.sin(a)) * ext]); }
  else prof.push([0, -ext], [0, ext]);
  for (const nu of cu.list('nurb')) {
    const c = nurbPoints(nu); if (!c || c.pts.length < 2) { if (!c) ctx.skip('곡면'); continue; }
    const p = c.pts, N = p.length, base = co.length / 3, W = prof.length, tan = p.map((_, i) => n3([0, 1, 2].map(k => p[c.cyc ? (i + 1) % N : Math.min(i + 1, N - 1)][k] - p[c.cyc ? (i + N - 1) % N : Math.max(i - 1, 0)][k])));
    let up = Math.abs(tan[0][2]) > .99 ? [0, 1, 0] : [0, 0, 1];
    for (let i = 0; i < N; i++) {
      const d = dot(up, tan[i]); up = n3(up.map((v, k) => v - d * tan[i][k]));
      const side = cross(tan[i], up);
      for (const [a, b] of prof) for (let k = 0; k < 3; k++) co.push(p[i][k] + (side[k] * a + up[k] * b) * p[i][3]);
    }
    for (let i = 0; i < (c.cyc ? N : N - 1); i++) for (let j = 0; j < (depth ? W : W - 1); j++) {
      const a = base + i * W, b = base + ((i + 1) % N) * W, k = (j + 1) % W;
      lv.push(a + j, a + k, b + k, b + j); off.push(lv.length); mat.push(nu.num('mat_nr'));
    }
  }
  if (!lv.length) return null;
  return { co: Float32Array.from(co), off: Int32Array.from(off), lv: Int32Array.from(lv), mat: Int32Array.from(mat), smooth: new Uint8Array(mat.length).fill(1), uv: null, col: null, ed: [], org: null, flip: null, thresh: null };
}

/* ───────── 그릴 삼각형으로 ───────── */
function earClip(m, s, e, fn, p, out) {
  const n = e - s, ax = Math.abs(fn[p * 3]), ay = Math.abs(fn[p * 3 + 1]), az = Math.abs(fn[p * 3 + 2]);
  const [u, v, g] = az >= ax && az >= ay ? [0, 1, fn[p * 3 + 2]] : ax >= ay ? [1, 2, fn[p * 3]] : [2, 0, fn[p * 3 + 1]], sg = g < 0 ? -1 : 1;
  const x = [], y = [], idx = [];
  for (let i = 0; i < n; i++) { x.push(m.co[m.lv[s + i] * 3 + u] * sg); y.push(m.co[m.lv[s + i] * 3 + v]); idx.push(i); }
  const area = (a, b, c) => (x[b] - x[a]) * (y[c] - y[a]) - (x[c] - x[a]) * (y[b] - y[a]);
  let guard = 0, i = 0;
  while (idx.length > 3) {
    const k = idx.length, a = idx[(i + k - 1) % k], b = idx[i % k], c = idx[(i + 1) % k];
    let ear = area(a, b, c) > 0;
    if (ear) for (const q of idx) if (q !== a && q !== b && q !== c && area(a, b, q) >= 0 && area(b, c, q) >= 0 && area(c, a, q) >= 0) { ear = false; break; }
    if (ear || guard > k) { out.push(s + a, s + b, s + c); idx.splice(i % k, 1); guard = 0; } else { i++; guard++; }
    i %= idx.length;
  }
  out.push(s + idx[0], s + idx[1], s + idx[2]);
}
function toTriangles(m, needCol, movable) {
  const { co, off, lv } = m, P = off.length - 1, L = lv.length, fn = faceNormals(m), E = new EdgeMap(m), cosT = m.thresh == null ? -2 : Math.cos(m.thresh);
  // 부드럽게 이어지는 면끼리 같은 꼭짓점의 법선을 합친다
  const root = new Int32Array(L), face = new Int32Array(L), find = i => { while (root[i] !== i) { root[i] = root[root[i]]; i = root[i]; } return i; }, sharp = new Uint8Array(E.n);
  for (const e of m.ed) if (e.sharp) { const i = E.find(e.a, e.b); if (i >= 0) sharp[i] = 1; }
  for (let p = 0; p < P; p++) for (let i = off[p]; i < off[p + 1]; i++) { root[i] = i; face[i] = p; }
  const next = i => (i + 1 < off[face[i] + 1] ? i + 1 : off[face[i]]);
  for (let e = 0; e < E.n; e++) if (E.cnt[e] === 2 && !sharp[e]) {
    const i = E.f1[e], j = E.f2[e], p = face[i], q = face[j];
    if (!m.smooth[p] || !m.smooth[q]) continue;
    if (cosT > -2 && fn[p * 3] * fn[q * 3] + fn[p * 3 + 1] * fn[q * 3 + 1] + fn[p * 3 + 2] * fn[q * 3 + 2] < cosT) continue;
    const i2 = next(i), j2 = next(j), same = lv[i] === lv[j];
    root[find(i)] = find(same ? j : j2); root[find(i2)] = find(same ? j2 : j);
  }
  const normals = (co, fn) => {
    const nor = new Float32Array(L * 3);
    for (let i = 0; i < L; i++) {
      const p = face[i], s = off[p], n = off[p + 1] - s, k = i - s, r = find(i) * 3;
      const w = m.smooth[p] ? cornerAngle(co, lv[s + (k + n - 1) % n] * 3, lv[i] * 3, lv[s + (k + 1) % n] * 3) : 1;
      for (let c = 0; c < 3; c++) nor[r + c] += fn[p * 3 + c] * w;
    }
    return nor;
  };
  const place = (co, nor, pos, out) => {
    for (let i = 0; i < N; i++) {
      const s = src[i], r = find(s) * 3, l = Math.hypot(nor[r], nor[r + 1], nor[r + 2]) || 1;
      for (let k = 0; k < 3; k++) { pos[i * 3 + k] = co[lv[s] * 3 + k]; out[i * 3 + k] = nor[r + k] / l; }
    }
  };
  // 같은 점은 한 번만 보낸다
  const V = co.length / 3, head = new Int32Array(V).fill(-1), link = new Int32Array(L), id = new Int32Array(L), src = new Int32Array(L);
  const uv = m.uv, col = needCol ? m.col : null;
  let N = 0;
  for (let i = 0; i < L; i++) {
    const v = lv[i], r = find(i);
    let q = head[v];
    for (; q >= 0; q = link[q]) if (find(q) === r && (!uv || (uv[q * 2] === uv[i * 2] && uv[q * 2 + 1] === uv[i * 2 + 1])) && (!col || (col[q * 3] === col[i * 3] && col[q * 3 + 1] === col[i * 3 + 1] && col[q * 3 + 2] === col[i * 3 + 2]))) break;
    if (q >= 0) id[i] = id[q]; else { link[i] = head[v]; head[v] = i; src[N] = i; id[i] = N++; }
  }
  const g = { pos: new Float32Array(N * 3), nor: new Float32Array(N * 3), uv: uv && new Float32Array(N * 2), col: col && new Float32Array(N * 3), idx: null, groups: [] };
  place(co, normals(co, fn), g.pos, g.nor);
  if (movable) {                          // 꼭짓점만 옮긴 같은 메시 → 달라진 점만 추려서 준다
    const pos0 = g.pos.slice(), nor0 = g.nor.slice();
    g.moved = co2 => {
      if (co2.length !== co.length) return null;
      const pos = new Float32Array(N * 3), nor = new Float32Array(N * 3), idx = [], eps = 1e-6;
      place(co2, normals(co2, faceNormals({ ...m, co: co2 })), pos, nor);
      for (let i = 0; i < N * 3; i++) { pos[i] -= pos0[i]; nor[i] -= nor0[i]; }
      for (let i = 0; i < N; i++) { const a = i * 3; if (Math.abs(pos[a]) + Math.abs(pos[a + 1]) + Math.abs(pos[a + 2]) > eps || Math.abs(nor[a]) + Math.abs(nor[a + 1]) + Math.abs(nor[a + 2]) > 1e-3) idx.push(i); }
      const d = new Float32Array(idx.length * 6);
      idx.forEach((v, i) => { for (let k = 0; k < 3; k++) { d[i * 6 + k] = pos[v * 3 + k]; d[i * 6 + 3 + k] = nor[v * 3 + k]; } });
      return { idx: Uint32Array.from(idx), d };
    };
  }
  for (let i = 0; i < N; i++) {
    const s = src[i];
    if (col) for (let k = 0; k < 3; k++) g.col[i * 3 + k] = col[s * 3 + k];
    if (uv) { g.uv[i * 2] = uv[s * 2]; g.uv[i * 2 + 1] = 1 - uv[s * 2 + 1]; }      // 그림을 뒤집지 않으려고 V를 뒤집는다
  }
  const byMat = new Map(), size = p => Math.max(0, off[p + 1] - off[p] - 2) * 3;
  for (let p = 0; p < P; p++) byMat.set(m.mat[p], (byMat.get(m.mat[p]) || 0) + size(p));
  let total = 0; const at = new Map();
  for (const k of [...byMat.keys()].sort((a, b) => a - b)) { g.groups.push({ start: total, count: byMat.get(k), mat: k }); at.set(k, total); total += byMat.get(k); }
  g.idx = new Uint32Array(total);
  const tri = [];
  for (let p = 0; p < P; p++) {
    const s = off[p], n = off[p + 1] - s; if (n < 3) continue;
    let o = at.get(m.mat[p]); tri.length = 0;
    if (n === 3) tri.push(s, s + 1, s + 2);
    else if (n === 4) {
      const bad = (a, b, c) => { const A = lv[s + a] * 3, B = lv[s + b] * 3, C = lv[s + c] * 3, x = co[B] - co[A], y = co[B + 1] - co[A + 1], z = co[B + 2] - co[A + 2], u = co[C] - co[A], v = co[C + 1] - co[A + 1], w = co[C + 2] - co[A + 2]; return (y * w - z * v) * fn[p * 3] + (z * u - x * w) * fn[p * 3 + 1] + (x * v - y * u) * fn[p * 3 + 2] < 0; };
      if (bad(0, 1, 2) || bad(0, 2, 3)) tri.push(s, s + 1, s + 3, s + 1, s + 2, s + 3); else tri.push(s, s + 1, s + 2, s, s + 2, s + 3);
    } else earClip(m, s, off[p + 1], fn, p, tri);
    for (const t of tri) g.idx[o++] = id[t];
    at.set(m.mat[p], o);
  }
  return g;
}

/* ───────── 재질: 노드를 거슬러 올라가 색과 그림을 찾는다 ───────── */
class Materials {
  constructor(f) { this.f = f; this.list = []; this.images = []; this.seen = new Map(); this.imgSeen = new Map(); this.trees = new Map(); }
  index(ma) {
    if (!ma) return -1;
    if (!this.seen.has(ma.off)) { this.seen.set(ma.off, this.list.length); this.list.push(this.read(ma)); }
    return this.seen.get(ma.off);
  }
  image(im) {
    if (!im) return -1;
    if (!this.imgSeen.has(im.off)) {
      let pk = im.ptr('packedfile');
      if (!pk) for (const p of im.list('packedfiles')) if ((pk = p.ptr('packedfile'))) break;
      const b = pk && pk.blk('data');
      this.imgSeen.set(im.off, this.images.length);
      this.images.push({ name: im.str('name').split(/[\\/]/).pop() || im.name, data: b ? this.f.u8.slice(b.off, b.off + Math.min(b.len, pk.num('size') || b.len)) : null });
    }
    return this.imgSeen.get(im.off);
  }
  read(ma) {
    const lin = this.f.version >= 250 ? v => v : v => v ** 2.2;
    const out = { name: ma.name, color: [ma.num('r', .8), ma.num('g', .8), ma.num('b', .8)].map(lin), metal: ma.num('metallic', 0), rough: ma.num('roughness', .5) || .5, alpha: 1, emit: null, map: null, vcol: false, normal: null, roughMap: null, metalMap: null, cutout: false };
    const tree = (ma.num('use_nodes') || this.f.version >= 500) && ma.ptr('nodetree');
    if (tree) { const s = this.surface(tree); if (s) return Object.assign(out, s); return out; }
    if (ma.has('mtex')) {                 // 2.7 이전의 내장 렌더러 재질
      if (ma.num('mode') & (1 << 16 | 64)) out.alpha = Math.max(.15, ma.num('alpha', 1));
      if (ma.num('mode') & 16) out.vcol = true;
      const b = ma.f, d = ma.st.fields.get('mtex');
      for (let i = 0; i < d.count; i++) {
        const mt = b.at(b.find(b.addr(ma.off + d.off + i * b.ptr), ma.block)), tex = mt && mt.ptr('tex');
        if (!tex || !(mt.num('mapto') & 1) || tex.num('type') !== 8 || !tex.ptr('ima')) continue;
        const sz = mt.arr('size') || [1, 1], of = mt.arr('ofs') || [0, 0];
        out.map = { img: this.image(tex.ptr('ima')), uv: mt.str('uvname'), m: [sz[0], 0, 0, sz[1], .5 - .5 * sz[0] + of[0], .5 - .5 * sz[1] + of[1]] };
        out.color = [1, 1, 1]; break;
      }
    }
    return out;
  }
  tree(t) {
    if (!this.trees.has(t.off)) {
      const from = new Map();
      for (const l of t.list('links')) { const n = l.ptr('fromnode'), s = l.ptr('fromsock'), to = l.ptr('tosock'); if (n && s && to) from.set(to.off, { n, s, t }); }
      this.trees.set(t.off, { nodes: t.list('nodes'), from });
    }
    return this.trees.get(t.off);
  }
  input(n, ...names) { const l = n.list('inputs'); for (const k of names) { const s = l.find(x => x.str('name') === k && !(x.num('flag') & 8)) || l.find(x => x.str('name') === k); if (s) return s; } return null; }
  val(s) { const d = s && s.ptr('default_value'); return d && d.has('value') ? d.arr('value') : null; }
  // 소켓에 연결된 노드. 그룹과 경유점은 지나간다.
  src(s, ctx, depth = 0) {
    const c = s && this.tree(ctx.t).from.get(s.off);
    if (!c || depth > 24) return null;
    const id = c.n.str('idname');
    if (id === 'NodeReroute') return this.src(c.n.list('inputs')[0], ctx, depth + 1);
    if (id === 'ShaderNodeGroup') {
      const t = c.n.ptr('id'); if (!t) return null;
      const outs = this.tree(t).nodes.filter(n => n.str('idname') === 'NodeGroupOutput'), go = outs.find(n => n.num('flag') & 64) || outs[0];
      const i = go && go.list('inputs').find(x => x.str('identifier') === c.s.str('identifier')), inner = { t, up: ctx, node: c.n };
      return i && (this.src(i, inner, depth + 1) || { value: this.val(i) });
    }
    if (id === 'NodeGroupInput') {
      if (!ctx.up) return null;
      const i = ctx.node.list('inputs').find(x => x.str('identifier') === c.s.str('identifier'));
      return i && (this.src(i, ctx.up, depth + 1) || { value: this.val(i) });
    }
    return { n: c.n, id, s: c.s, ctx };
  }
  // 색 소켓 → { color, map, vcol }
  color(s, ctx, depth = 0) {
    if (!s) return { color: [.8, .8, .8] };
    const r = this.src(s, ctx), own = this.val(s);
    const flat = v => ({ color: v ? (v.length === 1 ? [v[0], v[0], v[0]] : v.slice(0, 3)) : [.8, .8, .8] });
    if (!r || depth > 16) return flat(own);
    if (r.value !== undefined) return flat(r.value);
    const { n, id } = r, c = r.ctx, go = x => this.color(x, c, depth + 1);
    if (id === 'ShaderNodeTexImage') { const map = this.texture(n, c); return map ? { color: [1, 1, 1], map, alphaSocket: r.s.str('name') === 'Alpha' } : { color: [.8, .8, .8] }; }
    if (id === 'ShaderNodeRGB' || id === 'ShaderNodeValue') return flat(this.val(n.list('outputs')[0]));
    if (id === 'ShaderNodeVertexColor' || id === 'ShaderNodeAttribute') return { color: [1, 1, 1], vcol: true };
    if (id === 'ShaderNodeBlackbody') return { color: [1, .75, .5] };
    if (id === 'ShaderNodeValToRGB') {
      const cb = n.ptr('storage'), b = cb && cb.st.fields.get('data'), st = b && this.f.byType.get('CBData'), k = cb ? Math.max(1, cb.num('tot')) : 0, sum = [0, 0, 0];
      for (let i = 0; i < k; i++) { const d = new Rec(this.f, st, cb.off + b.off + i * st.size, cb.block); ['r', 'g', 'b'].forEach((x, j) => sum[j] += d.num(x) / k); }
      return k ? { color: sum, rough: true } : flat();
    }
    if (id === 'ShaderNodeMixRGB' || id === 'ShaderNodeMix') {
      const l = n.list('inputs'), color = id === 'ShaderNodeMixRGB' ? l.slice(1, 3) : l.filter(x => /^[AB]_Color$/.test(x.str('identifier'))), fs = l[0];
      const a = go(color[0]), b = go(color[1]), linked = this.src(fs, c), w = linked ? .5 : (this.val(fs) || [.5])[0], mode = n.num(id === 'ShaderNodeMix' ? 'custom2' : 'custom1') || (n.ptr('storage')?.num('blend_type') ?? 0);
      if (mode === 2) { const t = a.map ? a : b.map ? b : a.vcol ? a : b, o = t === a ? b : a; return { ...t, vcol: a.vcol || b.vcol, color: t.color.map((v, i) => v * (o.map ? 1 : 1 - w + w * o.color[i])) }; }
      if (a.map || b.map) return a.map && (!b.map || w <= .5) ? a : b;
      if (mode === 0) return { color: a.color.map((v, i) => v * (1 - w) + b.color[i] * w), vcol: a.vcol || b.vcol };
      return a;
    }
    // 나머지 노드(색조, 감마, 분리 등)는 색 입력을 따라 지나간다
    const ins = n.list('inputs'), next = ins.find(x => /^(Color|Image|Vector)/.test(x.str('name')) && this.src(x, c)) || ins.find(x => this.src(x, c) && !/^(Fac|Factor|Scale)/.test(x.str('name')));
    if (/^ShaderNodeTex/.test(id)) {      // 무늬 노드: 두 색의 가운데
      const cs = ins.filter(x => /^Color/.test(x.str('name'))).slice(0, 2).map(go);
      return cs.length === 2 ? { color: cs[0].color.map((v, i) => (v + cs[1].color[i]) / 2) } : { color: [.5, .5, .5] };
    }
    if (next) return { ...go(next), rough: true };
    const cv = ins.find(x => x.str('name') === 'Color');
    return cv ? go(cv) : flat(own);
  }
  texture(n, ctx) {
    const im = n.ptr('id'); if (!im) return null;
    const map = { img: this.image(im), uv: '', m: null, clip: n.ptr('storage')?.num('extension') === 1 };
    let v = this.src(this.input(n, 'Vector'), ctx);
    if (v && v.id === 'ShaderNodeMapping') {
      const g = (...k) => { const s = this.input(v.n, ...k); return s && !this.src(s, v.ctx) ? this.val(s) : null; }, st = v.n.ptr('storage');
      const sc = g('Scale') || st?.arr('size') || [1, 1, 1], lo = g('Location') || st?.arr('loc') || [0, 0, 0], ro = g('Rotation') || st?.arr('rot') || [0, 0, 0], a = Math.cos(ro[2]), b = Math.sin(ro[2]);
      map.m = [a * sc[0], b * sc[0], -b * sc[1], a * sc[1], lo[0], lo[1]];
      v = this.src(this.input(v.n, 'Vector'), v.ctx);
    }
    if (v && v.id === 'ShaderNodeUVMap') map.uv = v.n.ptr('storage')?.str('uv_map') || '';
    if (v && v.id === 'ShaderNodeAttribute') map.uv = v.n.ptr('storage')?.str('name') || '';
    return map;
  }
  surface(t) {
    const outs = this.tree(t).nodes.filter(n => n.str('idname') === 'ShaderNodeOutputMaterial'), ctx = { t }, o = outs.find(n => n.num('flag') & 64) || outs[0];
    const s = o && this.src(this.input(o, 'Surface'), ctx);
    return s && s.n ? this.shader(s, 0) : null;
  }
  shader({ n, id, ctx }, depth) {
    const one = (k, d) => { const s = this.input(n, ...[].concat(k)); if (!s) return d; const c = this.color(s, ctx); return c.map ? d : c.color[0]; };
    const base = (...k) => { const c = this.color(this.input(n, ...k), ctx); return { color: c.color, map: c.map || null, vcol: !!c.vcol }; };
    const tex = k => { const s = this.input(n, k), c = s && this.src(s, ctx) && this.color(s, ctx); return c && c.map && !c.rough ? c.map : null; };
    const normal = () => { const r = this.src(this.input(n, 'Normal'), ctx); if (!r || r.id !== 'ShaderNodeNormalMap') return null; const c = this.color(this.input(r.n, 'Color'), r.ctx); return c.map ? { ...c.map, k: (this.val(this.input(r.n, 'Strength')) || [1])[0] } : null; };
    switch (id) {
      case 'ShaderNodeBsdfPrincipled': {
        const o = { ...base('Base Color'), metal: one('Metallic', 0), rough: one('Roughness', .5), roughMap: tex('Roughness'), metalMap: tex('Metallic'), normal: normal() };
        if (o.roughMap) o.rough = 1;
        if (o.metalMap) o.metal = 1;
        const as = this.input(n, 'Alpha'), al = as && this.src(as, ctx) ? this.color(as, ctx) : null;
        if (al && al.map) { o.cutout = true; if (!al.alphaSocket || !o.map || al.map.img !== o.map.img) o.alphaMap = al.alphaSocket ? null : al.map; } else o.alpha = al ? al.color[0] : one('Alpha', 1);
        const tr = one(['Transmission Weight', 'Transmission'], 0); if (tr > .3) o.alpha = Math.min(o.alpha ?? 1, 1 - tr * .7);
        const k = one('Emission Strength', 1), e = this.color(this.input(n, 'Emission Color', 'Emission'), ctx);
        if (this.input(n, 'Emission Color', 'Emission') && k > 0 && (e.map || e.color.some(v => v > 0))) o.emit = { color: e.color, k: Math.min(k, 3), map: e.map || null };
        return o;
      }
      case 'ShaderNodeEmission': { const c = base('Color'), k = one('Strength', 1); return { color: [0, 0, 0], metal: 0, rough: 1, emit: { color: c.color, map: c.map, k: Math.min(k, 3) } }; }
      case 'ShaderNodeBsdfTransparent': return { color: [1, 1, 1], metal: 0, rough: 1, alpha: 0 };
      case 'ShaderNodeBsdfGlass': case 'ShaderNodeBsdfRefraction': return { ...base('Color'), metal: 0, rough: one('Roughness', 0), alpha: .3 };
      case 'ShaderNodeBsdfGlossy': case 'ShaderNodeBsdfAnisotropic': case 'ShaderNodeBsdfMetallic': return { ...base('Color', 'Base Color'), metal: 1, rough: one('Roughness', .2), normal: normal() };
      case 'ShaderNodeMixShader': case 'ShaderNodeAddShader': {
        if (depth > 12) return null;
        const ins = n.list('inputs'), mix = id === 'ShaderNodeMixShader', [x, y] = (mix ? ins.slice(1, 3) : ins).map(s => { const r = this.src(s, ctx); return r && r.n ? this.shader(r, depth + 1) : null; });
        if (!x || !y) return x || y;
        if (!mix) return { ...x, emit: x.emit || y.emit };
        const fc = this.src(ins[0], ctx) ? this.color(ins[0], ctx) : null, w = fc ? .5 : (this.val(ins[0]) || [.5])[0], cx = x.alpha === 0, cy = y.alpha === 0;
        if (cx !== cy) { const t = cx ? y : x; return fc ? (fc.map ? { ...t, cutout: true, alphaMap: fc.alphaSocket ? null : fc.map } : t) : { ...t, alpha: (t.alpha ?? 1) * (cx ? w : 1 - w) }; }
        if (fc || x.map || y.map) return x.metal && !y.metal && fc ? y : w <= .5 ? x : y;   // 프레넬로 섞은 광택은 바탕 쪽을 쓴다
        return { ...x, color: x.color.map((v, i) => v * (1 - w) + y.color[i] * w), metal: x.metal * (1 - w) + y.metal * w, rough: x.rough * (1 - w) + y.rough * w, emit: x.emit || y.emit };
      }
    }
    const c = this.input(n, 'Color', 'Base Color');
    return c ? { ...base('Color', 'Base Color'), metal: 0, rough: one('Roughness', .8), normal: normal() } : null;
  }
}

/* ───────── 장면 ───────── */
const MAX_CORNERS = 3e6;                   // 휴대폰 메모리를 넘지 않게 세분화를 줄이는 기준
export async function readBlend(buf, tell = () => {}) {
  const f = await BlendFile.open(buf);
  tell('build');
  const skipped = new Set(), worlds = new Map(), mats = new Materials(f), geoms = [], objects = [], cache = new Map(), shapes = new Map();
  let used = 0, busy = new Set();
  const ctx = {
    skip: s => skipped.add(s), room: () => MAX_CORNERS - used, lowered: false,
    // 셰이프 키를 다시 계산할 때는 기본 모양에서 정한 것(거울에서 붙일 점 등)을 그대로 써야 점의 수가 같다
    tape: null, turn: -1, keep(make) { if (this.turn >= 0) return this.tape[this.turn++]; const v = make(); this.tape?.push(v); return v; },
    world(ob) {
      if (worlds.has(ob.off)) return worlds.get(ob.off);
      if (busy.has(ob.off)) return I4();
      busy.add(ob.off);
      const saved = ob.arr('obmat') || ob.arr('object_to_world');
      const w = isSet(saved) ? saved : localToWorld(ob);
      busy.delete(ob.off); worlds.set(ob.off, w);
      return w;
    },
  };
  function localToWorld(ob) {             // 4.1부터는 계산된 위치가 파일에 없다
    const loc = ob.arr('loc'), dl = ob.arr('dloc'), sz = ob.arr('size'), ds = ob.arr('dscale') || [1, 1, 1], mode = ob.num('rotmode');
    const R = mode === 0 ? mul(quatMat(ob.arr('dquat')), quatMat(ob.arr('quat'))) : mode < 0 ? mul(axisMat(ob.arr('drotAxis'), ob.num('drotAngle')), axisMat(ob.arr('rotAxis'), ob.num('rotAngle'))) : mul(eulerMat(ob.arr('drot'), mode), eulerMat(ob.arr('rot'), mode));
    for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) R[c * 4 + r] *= sz[c] * ds[c];
    for (let k = 0; k < 3; k++) R[12 + k] = loc[k] + dl[k];
    if (ob.list('constraints').some(c => !(c.num('flag') & 528) && c.num('enforce', 1) > 0)) ctx.skip('컨스트레인트');
    const pa = ob.ptr('parent');
    if (!pa) return R;
    let pw = ctx.world(pa);
    if ((ob.num('partype') & 15) === 7) {
      const ch = pa.ptr('pose')?.list('chanbase').find(c => c.str('name') === ob.str('parsubstr')), pm = ch && ch.arr('pose_mat');
      if (isSet(pm)) {
        const a = ch.arr('pose_head'), b = ch.arr('pose_tail'), t = ob.has('parent_bone_head_tail_factor') ? ob.num('parent_bone_head_tail_factor') : 1;
        for (let k = 0; k < 3; k++) pm[12 + k] = a[k] + (b[k] - a[k]) * t;
        pw = mul(pw, pm);
      }
    }
    return mul(mul(pw, ob.arr('parentinv')), R);
  }

  function geometry(ob, data, type) {
    const plain = !ob.list('modifiers').length, key = plain ? 'd' + data.off : 'o' + ob.off;
    if (cache.has(key)) return cache.get(key);
    let m = null, keys = [];
    const slots = slotMaterials(ob, data);
    if (type === 1) {
      m = readMesh(data);
      if (m) { keys = shapeKeys(m, data, ob); const want = slots.map(i => mats.list[i]?.map?.uv).find(Boolean), named = want && m.uvNamed && m.uvNamed(want); if (named) m.uv = named; }
    } else m = curveMesh(data, ctx);
    let id = -1;
    if (m) {
      const base = m, before = used, tape = ctx.tape = [], build = b => (plain ? b : modifiers({ ...b, co: b.co.slice() }, ob, data, ctx.world(ob), ctx));
      ctx.turn = -1;
      m = build(base);
      if (m.off.length > 1) {
        const g = toTriangles(m, slots.some(i => mats.list[i]?.vcol), keys.length > 0), moved = g.moved;
        used += m.lv.length; delete g.moved;
        id = geoms.push(g) - 1;
        g.keys = keys.map(({ name, min, max, value }) => ({ name, min, max, value }));
        if (keys.length) shapes.set(id, k => {
          const d = keys[k]?.delta(), now = used;
          if (!d) return null;
          for (let i = 0; i < d.length; i++) d[i] += base.co[i];
          ctx.tape = tape; ctx.turn = 0; used = before;
          try { return moved(build({ ...base, co: d }).co); } finally { used = now; ctx.turn = -1; }
        });
      }
    }
    cache.set(key, id);
    return id;
  }
  function slotMaterials(ob, data) {
    const n = Math.max(ob.num('totcol'), data.num('totcol')), own = ob.ptrs('mat', n), shared = data.ptrs('mat', n), bits = ob.blk('matbits'), out = [];
    for (let i = 0; i < n; i++) out.push(mats.index((bits ? i < bits.len && f.u8[bits.off + i] : ob.num('colbits') >> i & 1) ? own[i] : shared[i] || own[i]));
    return out;
  }
  function add(ob, pre, depth, inst) {
    if (ob.num('restrictflag') & 1) return;
    const world = pre ? mul(pre, ctx.world(ob)) : ctx.world(ob), type = ob.num('type'), grp = ob.ptr('dup_group') || ob.ptr('instance_collection');
    if (grp && ob.num('transflag') & 256 && depth < 8) {
      const o = grp.arr('dupli_ofs') || grp.arr('instance_offset') || [0, 0, 0], M = mul(world, move(-o[0], -o[1], -o[2]));
      for (const c of members(grp, new Set())) add(c, M, depth + 1, true);
    }
    const data = ob.ptr('data');
    if (!data) { if (type === 1 && ob.addr('data')) ctx.skip('다른 파일에서 연결한 물체'); return; }
    if (type > 2) { const k = { 3: '곡면', 4: '글자', 5: '메타볼', 26: '그리스 펜슬', 29: '그리스 펜슬', 27: '헤어 커브', 28: '포인트 클라우드' }[type]; if (k) ctx.skip(k); return; }
    if (type < 1) return;
    const dt = ob.num('dt'); if (dt === 1 || dt === 2) { hiddenWire.push([ob, world]); return; }     // 선으로만 보이게 한 보조 물체
    place(ob, data, type, world);
  }
  function place(ob, data, type, world) {
    const g = geometry(ob, data, type);
    if (g >= 0) objects.push({ name: ob.name, geom: g, mats: slotMaterials(ob, data), matrix: world });
  }
  function members(col, seen) {
    if (seen.has(col.off) || col.num('flag') & 1 && f.version >= 280) return [];
    seen.add(col.off);
    return [...col.list('gobject').map(o => o.ptr('ob')).filter(Boolean), ...col.list('children').flatMap(c => { const k = c.ptr('collection'); return k ? members(k, seen) : []; })];
  }

  const hiddenWire = [], glob = f.all('GLOB')[0], scene = glob?.ptr('curscene') || f.all('SC')[0], pick = new Map();
  if (scene) {
    const lays = scene.list('view_layers'), vl = lays.find(l => glob && l.off === glob.ptr('cur_view_layer')?.off) || lays[0];
    if (vl) {
      const hidden = new Set(vl.list('object_bases').filter(b => b.num('flag') & 256).map(b => b.ptr('object')?.off));
      const walk = lc => {
        const c = lc.ptr('collection');
        if (!c || lc.num('flag') & (16 | 128) || c.num('flag') & 1) return;
        for (const o of c.list('gobject')) { const ob = o.ptr('ob'); if (ob && !hidden.has(ob.off)) pick.set(ob.off, ob); }
        lc.list('layer_collections').forEach(walk);
      };
      vl.list('layer_collections').forEach(walk);
    } else for (const b of scene.list('base')) { const ob = b.ptr('object'); if (ob && b.num('lay') & scene.num('lay')) pick.set(ob.off, ob); }
  }
  for (const ob of pick.values()) add(ob, null, 0);
  if (!objects.length) for (const [ob, w] of hiddenWire) place(ob, ob.ptr('data'), ob.num('type'), w);
  if (!objects.length) for (const ob of f.all('OB')) { const d = ob.ptr('data'), t = ob.num('type'); if (d && (t === 1 || t === 2)) place(ob, d, t, ctx.world(ob)); }

  const usedImg = new Set(mats.list.flatMap(m => [m.map, m.normal, m.roughMap, m.metalMap, m.alphaMap, m.emit?.map]).filter(Boolean).map(m => m.img));
  return {
    version: f.version, objects, geoms, materials: mats.list, images: mats.images,
    missing: mats.images.filter((im, i) => usedImg.has(i) && !im.data).map(im => im.name), skipped: [...skipped], lowered: ctx.lowered,
    shape: (geom, key) => shapes.get(geom)?.(key) || null,      // 키 하나가 점을 옮기는 양 (쓸 때 계산)
  };
}

let shape = null;
if (typeof WorkerGlobalScope !== 'undefined') self.onmessage = async ({ data: q }) => {
  if (q.key !== undefined) {
    let r = null;
    try { r = shape(q.geom, q.key); } catch (e) { console.error(e); }
    postMessage({ geom: q.geom, key: q.key, moved: r }, r ? [r.idx.buffer, r.d.buffer] : []);
    return;
  }
  try {
    const r = await readBlend(q.buf, stage => postMessage({ stage })), move = [];
    shape = r.shape; delete r.shape;
    for (const g of r.geoms) for (const k of ['pos', 'nor', 'uv', 'col', 'idx']) if (g[k]) move.push(g[k].buffer);
    for (const i of r.images) if (i.data) move.push(i.data.buffer);
    postMessage({ done: r }, move);
  } catch (err) { postMessage({ error: String(err && err.message || err) }); }
};
