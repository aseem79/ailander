// Crystal cluster: for a folder. One crystal per item inside; recently changed items stand tall and bright,
// old ones settle low and dim; items others have cloned glow gold. Labels name the most recent few.
export default {
  name: 'Crystal cluster',
  mount(ctx) {
    const { THREE, root, palette } = ctx;
    const base = new THREE.Mesh(new THREE.CylinderGeometry(9, 9.6, 0.5, 6), new THREE.MeshStandardMaterial({ color: 0x151a26, metalness: 0.4, roughness: 0.6 }));
    base.position.y = 0.25; root.add(base);
    const title = ctx.label(ctx.target?.title ?? ctx.target?.name ?? 'folder', { size: 1.1, color: '#e6ecfa' }); title.position.set(0, 14, 0); root.add(title);
    const sub = ctx.label('', { size: 0.6, color: '#8b95ad' }); sub.position.set(0, 12.9, 0); root.add(sub);
    const seed = new THREE.Mesh(new THREE.OctahedronGeometry(0.9, 0), ctx.glow(palette.idle, 0.8)); seed.position.y = 1.6; root.add(seed);

    const geo = new THREE.OctahedronGeometry(1, 0); geo.scale(0.55, 1, 0.55); geo.translate(0, 1, 0);
    const crystals = new Map();
    const labels = [];
    for (let i = 0; i < 5; i++) { const l = ctx.label('', { size: 0.5, color: '#c9d1e3', bg: 'rgba(10,14,24,0.6)' }); l.visible = false; root.add(l); labels.push(l); }
    const DAY = 86400e3;
    const KIND = { skills: palette.ok, scripts: palette.secondary, apps: palette.accent, animations: palette.primary, pages: palette.secondary };

    return {
      onData(d) {
        const kids = Array.isArray(d?.children) ? d.children.slice(0, 60) : [];
        seed.visible = kids.length === 0;
        sub.setText(`${kids.length} item${kids.length === 1 ? '' : 's'}${d?.clones_in ? ` · cloned ${d.clones_in}×` : ''}`);
        const seen = new Set(), now = Date.now();
        kids.forEach((k, i) => {
          const key = String(k.path ?? i); seen.add(key);
          let c = crystals.get(key);
          if (!c) {
            const mat = new THREE.MeshStandardMaterial({ color: 0x2a3350, emissive: palette.primary.clone(), emissiveIntensity: 0.4, metalness: 0.3, roughness: 0.3, flatShading: true });
            const mesh = new THREE.Mesh(geo, mat); mesh.scale.set(1, 0.01, 1); root.add(mesh);
            ctx.clickable(mesh, { tooltip: k.title || k.path, onHover: (on) => { c.hover = on; }, onClick: () => ctx.open(k.path) });
            c = { mesh, mat, h: 0.01, want: 1, x: 0, z: 0, hover: false, phase: ctx.random() * 6 };
            crystals.set(key, c);
          }
          const age = Math.max(0, now - (Date.parse(k.updated_at) || now - 30 * DAY));
          const fresh = Math.max(0, 1 - age / (14 * DAY));
          c.want = 1.4 + fresh * 5 + Math.min(3, (Number(k.clones_in) || 0) * 0.8);
          const a = i * 2.39996, r = 1.6 + Math.sqrt(i) * 1.15;   // golden-angle spiral
          c.x = Math.cos(a) * Math.min(r, 8); c.z = Math.sin(a) * Math.min(r, 8);
          const col = (Number(k.clones_in) || 0) > 0 ? palette.accent : KIND[k.kind] || (k.type === 'folder' ? palette.secondary : palette.primary);
          c.mat.emissive.copy(col); c.mat.emissiveIntensity = 0.25 + fresh * 1.1;
          c.fresh = fresh;
        });
        for (const [key, c] of crystals) if (!seen.has(key)) { root.remove(c.mesh); c.mat.dispose(); crystals.delete(key); }
        const recent = [...kids].sort((a, b) => (Date.parse(b.updated_at) || 0) - (Date.parse(a.updated_at) || 0)).slice(0, labels.length);
        labels.forEach((l, i) => {
          const k = recent[i], c = k && crystals.get(String(k.path));
          l.visible = !!c;
          if (c) { l.setText(k.title || k.path); l.userData.c = c; }
        });
      },
      update(dt, t) {
        const e = Math.min(1, dt * 3);
        for (const c of crystals.values()) {
          c.h += (c.want - c.h) * e;
          const s = c.hover ? 1.15 : 1;
          c.mesh.scale.set(s, Math.max(0.01, c.h * (1 + 0.03 * Math.sin(t * 1.5 + c.phase))), s);
          c.mesh.position.x += (c.x - c.mesh.position.x) * e; c.mesh.position.z += (c.z - c.mesh.position.z) * e; c.mesh.position.y = 0.5;
          c.mesh.rotation.y += dt * 0.2 * (0.3 + (c.fresh || 0));
        }
        for (const l of labels) { const c = l.userData.c; if (l.visible && c) l.position.set(c.mesh.position.x, 0.5 + c.h * 2 + 0.9, c.mesh.position.z); }
        seed.rotation.y += dt * 0.5;
      },
    };
  },
};
