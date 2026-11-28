// Agent orb: an agent's face. The core glows while the agent is live and dims when it rests; each running session is a
// ring around it, coloured by provider; every new command sends a spark round the core; points sit on the base.
export default {
  name: 'Agent orb',
  mount(ctx) {
    const { THREE, root, palette } = ctx;
    const PROVIDER = { claude: '#ffb36b', openai: '#38d39f', gemini: '#7fb2ff', openrouter: '#b99cff' };
    const ease = (dt, k = 4) => Math.min(1, dt * k);

    // base: a dark rounded plinth with a glowing rim
    const base = new THREE.Mesh(new THREE.CylinderGeometry(6.5, 7, 0.6, 64), new THREE.MeshStandardMaterial({ color: 0x161b28, metalness: 0.45, roughness: 0.55 }));
    base.position.y = 0.3; root.add(base);
    const rimMat = ctx.glow(palette.primary, 1.2);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(6.6, 0.08, 8, 128).rotateX(Math.PI / 2), rimMat); rim.position.y = 0.62; root.add(rim);
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.6, 3.6, 16), new THREE.MeshStandardMaterial({ color: 0x232a3d, metalness: 0.5, roughness: 0.45 }));
    stem.position.y = 2.4; root.add(stem);

    // core
    const coreMat = new THREE.MeshStandardMaterial({ color: 0x1d2335, emissive: palette.primary.clone(), emissiveIntensity: 0.2, metalness: 0.3, roughness: 0.35, flatShading: true });
    const core = new THREE.Mesh(new THREE.IcosahedronGeometry(2.1, 1), coreMat); core.position.y = 7; root.add(core);
    const shellMat = new THREE.MeshStandardMaterial({ color: 0x9fb8ff, transparent: true, opacity: 0.08, metalness: 0.1, roughness: 0.2, depthWrite: false });
    const shell = new THREE.Mesh(new THREE.SphereGeometry(3.1, 32, 16), shellMat); shell.position.y = 7; root.add(shell);

    // session rings (pooled)
    const ringGeo = new THREE.TorusGeometry(1, 0.07, 8, 96);
    const rings = [];
    for (let i = 0; i < 6; i++) {
      const mat = ctx.glow('#7fb2ff', 1.6); mat.transparent = true; mat.opacity = 0;
      const m = new THREE.Mesh(ringGeo, mat); m.position.y = 7; m.scale.setScalar(3.6 + i * 0.55);
      m.rotation.set(Math.PI / 2 + (ctx.random() - 0.5) * 1.2, ctx.random() * Math.PI, 0);
      m.userData = { spin: 0.25 + ctx.random() * 0.35, on: 0, want: 0 };
      root.add(m); rings.push(m);
    }

    // sparks: one per recent command, orbiting the core
    const SPARKS = 48;
    const sparkMat = ctx.glow('#ffd79a', 2.4);
    const sparks = new THREE.InstancedMesh(new THREE.SphereGeometry(0.16, 8, 6), sparkMat, SPARKS);
    sparks.instanceMatrix.setUsage(THREE.DynamicDrawUsage); root.add(sparks);
    const spark = Array.from({ length: SPARKS }, () => ({ life: 0, r: 3, a: 0, tilt: 0, speed: 1 }));
    let nextSpark = 0;
    const fire = (n) => { for (let k = 0; k < Math.min(n, 12); k++) { const s = spark[nextSpark++ % SPARKS]; Object.assign(s, { life: 1, r: 2.8 + ctx.random() * 1.6, a: ctx.random() * Math.PI * 2, tilt: (ctx.random() - 0.5) * 1.6, speed: 1.5 + ctx.random() * 2 }); } };
    const m4 = new THREE.Matrix4(), v = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3();

    // labels
    const name = ctx.label(ctx.agent?.name ?? ctx.target?.name ?? 'agent', { size: 1.3, color: '#eef3ff' }); name.position.set(0, 12.6, 0); root.add(name);
    const status = ctx.label('resting', { size: 0.75, color: '#8b95ad' }); status.position.set(0, 11.3, 0); root.add(status);
    const activity = ctx.label('', { size: 0.6, color: '#ffe0b0', bg: 'rgba(10,14,24,0.7)' }); activity.position.set(0, 10.3, 0); activity.visible = false; root.add(activity);
    const pts = ctx.label('', { size: 0.7, color: '#ffd79a' }); pts.position.set(0, 1.6, 6.9); root.add(pts);

    let live = 0, liveWant = 0, lastCounts = new Map(), beat = 0;
    return {
      onData(d) {
        if (!d || typeof d !== 'object') return;
        const sessions = Array.isArray(d.sessions) ? d.sessions.slice(0, rings.length) : [];
        liveWant = d.live ? 1 : 0;
        rings.forEach((r, i) => {
          const s = sessions[i];
          r.userData.want = s ? 1 : 0;
          if (s) r.material.color.set(PROVIDER[s.provider] || '#7fb2ff').multiplyScalar(1.6);
        });
        let fresh = 0;
        for (const s of sessions) {
          const n = Number(s.commands) || 0, before = lastCounts.get(s.id);
          if (before != null && n > before) fresh += n - before;
          lastCounts.set(s.id, n);
        }
        if (fresh) { fire(fresh); beat = 1; }
        const top = sessions[0];
        status.setText(d.live ? `● live · ${sessions.length > 1 ? `${sessions.length} sessions` : top?.profile ?? 'running'}` : 'resting');
        status.setColor(d.live ? '#7ff0c4' : '#8b95ad');
        activity.visible = !!(d.live && top);
        if (top) activity.setText(`${top.model ?? top.provider ?? ''} · ${Number(top.commands) || 0} commands${top.last_command ? ` · ${top.last_command}` : ''}`);
        const p = Number(d.points) || 0;
        pts.setText(`${Math.round(p)} points${d.clones_in ? ` · cloned ${d.clones_in}×` : ''}`);
      },
      update(dt, t) {
        live += (liveWant - live) * ease(dt, 2);
        beat = Math.max(0, beat - dt * 1.5);
        const glow = 0.18 + live * (1.1 + 0.35 * Math.sin(t * 2.2)) + beat * 1.2;
        coreMat.emissiveIntensity = glow;
        coreMat.emissive.copy(palette.primary).lerp(palette.accent, beat * 0.7);
        rimMat.color.copy(live > 0.5 ? palette.ok : palette.primary).multiplyScalar(0.6 + live * 0.9);
        core.rotation.y += dt * (0.15 + live * 0.6 + beat * 2);
        core.rotation.x += dt * 0.07;
        core.position.y = shell.position.y = 7 + Math.sin(t * 0.9) * (0.15 + live * 0.25);
        shellMat.opacity = 0.05 + live * 0.08;
        for (const r of rings) {
          r.userData.on += (r.userData.want - r.userData.on) * ease(dt, 3);
          r.material.opacity = r.userData.on;
          r.visible = r.userData.on > 0.01;
          r.rotation.z += dt * r.userData.spin * (0.4 + live);
          r.position.y = core.position.y;
        }
        for (let i = 0; i < SPARKS; i++) {
          const s = spark[i];
          s.life = Math.max(0, s.life - dt * 0.45);
          s.a += dt * s.speed;
          v.set(Math.cos(s.a) * s.r, core.position.y + Math.sin(s.a) * s.tilt * s.r * 0.4, Math.sin(s.a) * s.r);
          sc.setScalar(s.life > 0 ? 0.4 + s.life : 0.0001);
          sparks.setMatrixAt(i, m4.compose(v, q, sc));
        }
        sparks.instanceMatrix.needsUpdate = true;
      },
    };
  },
};
