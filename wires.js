/* Сшивка ниток контактного провода.
   В данных OSM провод разбит на куски, между концами которых остаются зазоры
   3–30 м — в 3D это выглядит как обрыв контактной сети. Здесь соседние куски,
   смотрящие друг на друга, склеиваются в одну нитку (провес считается заново
   от начала нитки, поэтому шва не видно). */

const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

// направление «наружу» от конца нитки (в сторону продолжения)
function outward(p, atEnd) {
  let a, b;
  if (atEnd) { a = p[p.length - 2]; b = p[p.length - 1]; }
  else { a = p[1]; b = p[0]; }
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
}

export function weldCorridors(list, opts = {}) {
  const maxGap = opts.maxGap || 30;      // максимальный зазор, который считаем швом
  const minGap = opts.minGap || 2.5;     // ближе — это уже стык/петля, не трогаем
  const cosMin = opts.cosMin || 0.75;    // насколько «в створ» должны смотреть концы
  const items = (list || [])
    .filter((t) => (t.p || []).length >= 2)
    .map((t) => ({ p: t.p.map((q) => [q[0], q[1]]), w: t.w || 9, dead: false }));

  let joins = 0;
  let merged = true;
  let guard = 0;
  while (merged && guard++ < 5000) {
    merged = false;
    for (let i = 0; i < items.length && !merged; i++) {
      const A = items[i];
      if (A.dead) continue;
      for (const endA of [1, 0]) {
        if (merged) break;
        const ea = endA ? A.p[A.p.length - 1] : A.p[0];
        const oa = outward(A.p, endA === 1);
        for (let j = 0; j < items.length && !merged; j++) {
          if (j === i) continue;
          const B = items[j];
          if (B.dead) continue;
          for (const endB of [0, 1]) {
            const eb = endB ? B.p[B.p.length - 1] : B.p[0];
            const d = dist(ea, eb);
            if (d < minGap || d > maxGap) continue;
            const v = [(eb[0] - ea[0]) / d, (eb[1] - ea[1]) / d];
            const ob = outward(B.p, endB === 1);
            if (oa[0] * v[0] + oa[1] * v[1] < cosMin) continue;          // A смотрит на B
            if (ob[0] * -v[0] + ob[1] * -v[1] < cosMin) continue;        // B смотрит на A
            // порядок точек B подбираем так, чтобы стык оказался на своём месте:
            // при склейке в хвост A нужен bp, начинающийся с eb; в голову — заканчивающийся eb
            const bp = ((endB === 0) === (endA === 1)) ? B.p.slice() : B.p.slice().reverse();
            A.p = endA === 1 ? A.p.concat(bp) : bp.concat(A.p);
            A.w = Math.max(A.w, B.w);
            B.dead = true;
            joins++;
            merged = true;
            break;
          }
        }
      }
    }
  }
  const out = items.filter((it) => !it.dead);
  return { corridors: out.map((it) => ({ p: it.p, w: it.w })), joins, before: items.length, after: out.length };
}
