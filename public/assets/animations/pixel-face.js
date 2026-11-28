export default {
  name: 'Pixel Face',
  mount(ctx) {
    const { THREE, root, palette, glow } = ctx;
    const ease = (dt, k = 4) => Math.min(1, dt * k);
    
    // Minimalist, clean base
    const baseMat = new THREE.MeshStandardMaterial({ color: 0x0a0c12, metalness: 0.8, roughness: 0.2 });
    const base = new THREE.Mesh(new THREE.BoxGeometry(8, 0.3, 8), baseMat);
    base.position.y = 0.15; 
    root.add(base);
    
    const gridHelper = new THREE.GridHelper(8, 8, 0x222a3f, 0x222a3f);
    gridHelper.position.y = 0.31; 
    root.add(gridHelper);

    // Floating central core: An Octahedron representing structure and focus
    const coreMat = new THREE.MeshStandardMaterial({ color: 0x121726, emissive: palette.primary.clone(), emissiveIntensity: 0.1, metalness: 0.6, roughness: 0.2, flatShading: true });
    const core = new THREE.Mesh(new THREE.OctahedronGeometry(2.2, 0), coreMat);
    core.position.y = 6.5; 
    root.add(core);
    
    // Glowing wireframe edges for the core
    const edgesGeo = new THREE.EdgesGeometry(core.geometry);
    const edgeGlow = glow(palette.primary, 1.0);
    const wireframe = new THREE.LineSegments(edgesGeo, edgeGlow);
    core.add(wireframe);

    // Session indicators: floating tetrahedrons orbiting the core
    const maxSessions = 4;
    const sessionGeo = new THREE.TetrahedronGeometry(0.6, 0);
    const sessions = [];
    const PROVIDER = { claude: '#ffb36b', openai: '#38d39f', gemini: '#7fb2ff', openrouter: '#b99cff' };
    for (let i = 0; i < maxSessions; i++) {
      const mat = new THREE.MeshStandardMaterial({ color: 0x7fb2ff, emissive: 0x7fb2ff, emissiveIntensity: 0, flatShading: true, transparent: true, opacity: 0 });
      const mesh = new THREE.Mesh(sessionGeo, mat);
      mesh.position.y = 6.5;
      mesh.userData = { angle: (Math.PI * 2 / maxSessions) * i, want: 0, on: 0, spinY: (ctx.random() - 0.5) * 2 };
      root.add(mesh);
      sessions.push(mesh);
    }

    // Command sparks/pulses: A burst of light scaling out
    const burstMat = glow(palette.accent, 2.0);
    burstMat.transparent = true; 
    burstMat.opacity = 0;
    const burst = new THREE.Mesh(new THREE.OctahedronGeometry(2.3, 0), burstMat);
    core.add(burst);

    // Labels
    const nameStr = ctx.agent?.name ?? ctx.target?.name ?? 'pixel';
    const nameLabel = ctx.label(nameStr.toUpperCase(), { size: 1.2, color: '#ffffff' });
    nameLabel.position.set(0, 12.0, 0); 
    root.add(nameLabel);
    
    const statusLabel = ctx.label('RESTING', { size: 0.65, color: '#556677' });
    statusLabel.position.set(0, 10.6, 0); 
    root.add(statusLabel);

    const detailLabel = ctx.label('', { size: 0.55, color: '#88aaff', bg: 'rgba(10,14,24,0.7)' });
    detailLabel.position.set(0, 9.6, 0); 
    detailLabel.visible = false; 
    root.add(detailLabel);

    const statsLabel = ctx.label('', { size: 0.65, color: '#8899aa' });
    statsLabel.position.set(0, -0.6, 5.0); 
    root.add(statsLabel);

    let live = 0, liveWant = 0;
    let pulseBeat = 0; 
    let lastCounts = new Map();

    return {
      onData(d) {
        if (!d || typeof d !== 'object') return;
        
        liveWant = d.live ? 1 : 0;
        const activeSessions = Array.isArray(d.sessions) ? d.sessions.slice(0, maxSessions) : [];
        
        sessions.forEach((mesh, i) => {
          const s = activeSessions[i];
          mesh.userData.want = s ? 1 : 0;
          if (s) {
            const color = PROVIDER[s.provider] || '#7fb2ff';
            mesh.material.color.set(color);
            mesh.material.emissive.set(color);
          }
        });

        let newCommands = 0;
        for (const s of activeSessions) {
          const n = Number(s.commands) || 0;
          const before = lastCounts.get(s.id);
          if (before != null && n > before) newCommands += n - before;
          lastCounts.set(s.id, n);
        }
        
        if (newCommands > 0) pulseBeat = 1;

        const top = activeSessions[0];
        if (d.live) {
          statusLabel.setText(`ONLINE [ ${activeSessions.length} SESSION${activeSessions.length > 1 ? 'S' : ''} ]`);
          statusLabel.setColor('#38d39f');
          detailLabel.visible = !!top;
          if (top) {
            detailLabel.setText(`${top.profile || 'unknown'} : ${top.model || top.provider} : cmds [${top.commands || 0}]`);
          }
        } else {
          statusLabel.setText('RESTING');
          statusLabel.setColor('#556677');
          detailLabel.visible = false;
        }

        const p = Math.round(Number(d.points) || 0);
        const c = d.clones_in || 0;
        const statsArr = [];
        if (p > 0) statsArr.push(`PTS ${p}`);
        if (c > 0) statsArr.push(`CLONES ${c}`);
        statsLabel.setText(statsArr.join(' | '));
      },
      
      update(dt, t) {
        live += (liveWant - live) * ease(dt, 2.5);
        pulseBeat = Math.max(0, pulseBeat - dt * 2.0); // decays quickly

        // Core animation
        const floatY = Math.sin(t * 1.5) * (0.15 + live * 0.2);
        core.position.y = 6.5 + floatY;
        
        // Clean, precise rotation
        core.rotation.y += dt * (0.15 + live * 0.4 + pulseBeat * 1.5);
        core.rotation.z += dt * (0.05 + live * 0.1);
        
        // Glow pulse and live state
        const glowLevel = 0.4 + (live * 0.6) + (pulseBeat * 1.2) + (Math.sin(t * 4) * live * 0.2);
        
        const baseGlowColor = live > 0.5 ? palette.ok : palette.primary;
        edgeGlow.color.copy(baseGlowColor).lerp(palette.accent, pulseBeat).multiplyScalar(glowLevel);
        
        coreMat.emissiveIntensity = 0.05 + (live * 0.1) + (pulseBeat * 0.2);
        coreMat.emissive.copy(palette.primary).lerp(palette.accent, pulseBeat);

        // Command burst effect
        if (pulseBeat > 0.01) {
          burst.scale.setScalar(1.0 + pulseBeat * 0.3);
          burstMat.opacity = pulseBeat * 0.8;
          burstMat.color.copy(palette.accent).multiplyScalar(pulseBeat * 2);
          burst.visible = true;
        } else {
          burst.visible = false;
        }

        // Orbiting sessions
        const orbitRadius = 4.2 + live * 0.4;
        sessions.forEach((mesh) => {
          mesh.userData.on += (mesh.userData.want - mesh.userData.on) * ease(dt, 3);
          mesh.material.opacity = mesh.userData.on;
          mesh.material.emissiveIntensity = mesh.userData.on * 0.6;
          mesh.visible = mesh.userData.on > 0.01;

          if (mesh.visible) {
            mesh.userData.angle += dt * (0.4 + live * 0.6);
            mesh.position.x = Math.cos(mesh.userData.angle) * orbitRadius;
            mesh.position.z = Math.sin(mesh.userData.angle) * orbitRadius;
            mesh.position.y = core.position.y;
            mesh.rotation.x += dt * 1.5;
            mesh.rotation.y += dt * mesh.userData.spinY;
          }
        });
      }
    };
  }
};
