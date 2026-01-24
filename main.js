import { initNetwork, gameState, updateMyPresence, broadcastEvent, isHost, updateWorldState, resetGameWorld, setRoomState } from './state.js';
import { initWorld, renderWorld } from './world.js';
import { lerp, getDistance, generateUUID, clamp } from './utils.js';
import nipplejs from 'nipplejs';

// --- Assets ---
const assets = {
    player: new Image(),
    enemyBasic: new Image(),
    enemyFast: new Image(),
    enemyElite: new Image(),
    projectile: new Image(),
    sfxShoot: new Audio('sfx_shoot.mp3'),
    sfxHit: new Audio('sfx_hit.mp3'),
    sfxSlow: new Audio('sfx_slow.mp3'),
};
assets.player.src = 'player.png';
assets.enemyBasic.src = 'enemy_basic.png';
assets.enemyFast.src = 'enemy_fast.png';
assets.enemyElite.src = 'enemy_elite.png';
assets.projectile.src = 'projectile.png';

const peerImageCache = {};
function getPeerImage(url) {
    if (!url) return assets.player;
    if (!peerImageCache[url]) {
        const img = new Image();
        img.src = url;
        img.crossOrigin = "Anonymous";
        peerImageCache[url] = img;
    }
    return peerImageCache[url];
}

// --- Config ---
const CONFIG = {
    playerSpeed: 300,
    fireRate: 0.2, // Seconds
    bulletSpeed: 800,
    enemySpawnRate: 2, // Base seconds
    shopRadius: 400,
    shopCooldown: 45
};

// --- Local Game State ---
const canvas = document.getElementById('game-canvas');
const ctx = canvas.getContext('2d');

let lastTime = 0;
let camera = { x: 0, y: 0 };
let input = {
    x: 0, y: 0, // Movement vector
    aimX: 0, aimY: 0, // Aim vector
    firing: false,
    interact: false
};

const player = {
    x: 0, y: 0,
    hp: 100, maxHp: 100,
    souls: 0,
    lastFire: 0,
    dead: false,
    shopCooldownTimer: 0,
    damageMult: 1,
    speedMult: 1,
    activeBuffs: {}
};

// Local Particles
let particles = [];
let localProjectiles = []; // Used for prediction, but truth is networked for hits?
// Actually, for simplicity/responsiveness:
// Local player spawns projectiles -> broadcast spawn event -> everyone simulates.
// Hit detection is done by the person who owns the projectile.

// Shop State
let shopOpen = false;
let shopTimer = 0;
let shopItems = [];
let portalLoc = null; // Coordinates for the shop portal

// --- Input Handling ---
function setupInput() {
    const keys = {};

    window.addEventListener('keydown', (e) => {
        keys[e.code] = true;
        if (e.code === 'KeyE') input.interact = true;
    });

    window.addEventListener('keyup', (e) => {
        keys[e.code] = false;
        if (e.code === 'KeyE') input.interact = false;
    });

    window.addEventListener('mousemove', (e) => {
        if (isMobile) return;
        const rect = canvas.getBoundingClientRect();
        const mouseX = e.clientX - rect.left;
        const mouseY = e.clientY - rect.top;
        
        // Calculate aim vector relative to center of screen (player)
        const centerX = canvas.width / 2;
        const centerY = canvas.height / 2;
        
        const dx = mouseX - centerX;
        const dy = mouseY - centerY;
        const mag = Math.sqrt(dx*dx + dy*dy);
        
        if (mag > 0) {
            input.aimX = dx / mag;
            input.aimY = dy / mag;
        }
    });

    window.addEventListener('mousedown', () => input.firing = true);
    window.addEventListener('mouseup', () => input.firing = false);

    // Update movement vector from keys
    setInterval(() => {
        if (!isMobile) {
            input.x = 0;
            input.y = 0;
            if (keys['KeyW']) input.y -= 1;
            if (keys['KeyS']) input.y += 1;
            if (keys['KeyA']) input.x -= 1;
            if (keys['KeyD']) input.x += 1;
            
            // Normalize
            const mag = Math.sqrt(input.x*input.x + input.y*input.y);
            if (mag > 0) {
                input.x /= mag;
                input.y /= mag;
            }
        }
    }, 16);
}

// Mobile Detection & Controls
let isMobile = false;
if ('ontouchstart' in window || navigator.maxTouchPoints > 0) {
    isMobile = true;
    document.getElementById('zone-joystick-left').style.display = 'block';
    document.getElementById('zone-joystick-right').style.display = 'block';
    
    const leftManager = nipplejs.create({
        zone: document.getElementById('zone-joystick-left'),
        mode: 'static',
        position: { left: '50%', top: '50%' },
        color: 'white'
    });
    
    const rightManager = nipplejs.create({
        zone: document.getElementById('zone-joystick-right'),
        mode: 'static',
        position: { left: '50%', top: '50%' },
        color: 'red'
    });

    leftManager.on('move', (evt, data) => {
        if (data.vector) {
            input.x = data.vector.x;
            input.y = -data.vector.y; // Nipple Y is inverted relative to screen Y
        }
    });
    leftManager.on('end', () => { input.x = 0; input.y = 0; });

    rightManager.on('move', (evt, data) => {
        if (data.vector) {
            input.aimX = data.vector.x;
            input.aimY = -data.vector.y;
            input.firing = true;
        }
    });
    rightManager.on('end', () => { input.firing = false; });
}

setupInput();

// --- Game Loop ---
async function start() {
    await initNetwork(
        () => { /* state update callback */ },
        handleNetworkEvent
    );
    
    // Init world with seed
    initWorld(gameState.seed);

    requestAnimationFrame(loop);
}

function handleNetworkEvent(data) {
    if (data.type === 'fire') {
        localProjectiles.push({
            x: data.x, y: data.y,
            vx: data.vx, vy: data.vy,
            life: 2.0,
            ownerId: data.clientId
        });
        playSound(assets.sfxShoot, 0.3);
    }
    if (data.type === 'hit') {
        // Visual effect
        createExplosion(data.x, data.y, '#fff');
        playSound(assets.sfxHit, 0.4);
    }
}

function createExplosion(x, y, color) {
    for(let i=0; i<8; i++) {
        particles.push({
            x: x, y: y,
            vx: (Math.random() - 0.5) * 200,
            vy: (Math.random() - 0.5) * 200,
            life: 0.5,
            color: color
        });
    }
}

function playSound(audio, vol) {
    const clone = audio.cloneNode();
    clone.volume = vol;
    clone.play().catch(e => {});
}

// Enemy AI (Host only logic, but shared state structure)
let enemySpawnTimer = 0;
const WAVE_DURATION = 45000; // 45s active
const REST_DURATION = 10000; // 10s rest

function updateHostLogic(dt) {
    if (!isHost()) return;

    let enemiesChanged = false;
    const currentEnemies = { ...gameState.enemies };
    const now = Date.now();
    const elapsed = now - gameState.waveStart;

    // 1. Wave Management
    if (gameState.phase === 'active') {
        if (elapsed > WAVE_DURATION) {
            setRoomState({
                phase: 'rest',
                waveStart: now
            });
            // We don't return here to allow existing enemies to keep moving
        } else {
            // Spawning Logic (Only during active phase)
            enemySpawnTimer -= dt;
            
            // Spawn Rate: Increases with Wave AND with time into the wave
            // Base: 2s. Wave 10: 1s.
            const waveIntensity = Math.min(gameState.wave * 0.1, 0.8);
            const timeIntensity = (elapsed / WAVE_DURATION) * 0.5; // Up to 50% faster spawn at end of wave
            const spawnInterval = CONFIG.enemySpawnRate / (1 + waveIntensity + timeIntensity);

            if (enemySpawnTimer <= 0 && Object.keys(currentEnemies).length < (40 + gameState.wave * 5)) {
                enemySpawnTimer = spawnInterval;
                
                // Pick a random player to spawn near
                const peerIds = Object.keys(gameState.peers);
                const targetId = peerIds[Math.floor(Math.random() * peerIds.length)];
                const target = gameState.peers[targetId];
                
                if (target && !target.dead) {
                    const angle = Math.random() * Math.PI * 2;
                    const dist = 900; 
                    const ex = target.x + Math.cos(angle) * dist;
                    const ey = target.y + Math.sin(angle) * dist;
                    
                    const id = generateUUID();
                    let type = 'basic';
                    let hp = 30;
                    let speed = 100;
                    
                    // Difficulty scaling
                    hp *= (1 + gameState.wave * 0.15);
                    speed *= (1 + gameState.wave * 0.03);

                    // Type Probabilities
                    const rand = Math.random();
                    if (gameState.wave >= 2 && rand < 0.25) type = 'fast';
                    if (gameState.wave >= 4 && rand < 0.05) type = 'elite';

                    if (type === 'fast') { speed *= 1.8; hp *= 0.6; }
                    if (type === 'elite') { speed *= 0.7; hp *= 4; }

                    currentEnemies[id] = {
                        id, type, x: ex, y: ey, hp, maxHp: hp, speed
                    };
                    enemiesChanged = true;
                }
            }
        }
    } else {
        // Rest Phase
        if (elapsed > REST_DURATION) {
             setRoomState({
                phase: 'active',
                wave: gameState.wave + 1,
                waveStart: now
            });
        }
    }

    // 2. Enemy Movement & Logic (Runs always, even in rest, until they die)
    const peers = Object.values(gameState.peers);
    
    for (const id in currentEnemies) {
        const enemy = currentEnemies[id];
        
        let closest = null;
        let minDist = 99999;
        
        peers.forEach(p => {
            if (p.dead) return;
            const d = getDistance(enemy.x, enemy.y, p.x, p.y);
            if (d < minDist) {
                minDist = d;
                closest = p;
            }
        });

        if (closest) {
            let currentSpeed = enemy.speed;
            
            let inTimeBubble = false;
            peers.forEach(p => {
                if (p.shopOpen && getDistance(enemy.x, enemy.y, p.x, p.y) < CONFIG.shopRadius) {
                    inTimeBubble = true;
                }
            });

            if (inTimeBubble) currentSpeed *= 0.1;

            const dx = closest.x - enemy.x;
            const dy = closest.y - enemy.y;
            const len = Math.sqrt(dx*dx + dy*dy);
            
            if (len > 10) {
                enemy.x += (dx / len) * currentSpeed * dt;
                enemy.y += (dy / len) * currentSpeed * dt;
            }
        }
        
        if (minDist > 2500) { // Aggressive culling
            delete currentEnemies[id];
            enemiesChanged = true;
        }
    }

    if (enemiesChanged) {
        updateWorldState(currentEnemies, gameState.wave);
    }
}

// Shop Logic
function triggerShop() {
    if (player.dead) return;
    
    // Pause physics? No, just slow down time locally (implemented in rendering/input/enemy AI)
    shopOpen = true;
    shopTimer = 5.0; // Seconds
    player.shopCooldownTimer = CONFIG.shopCooldown;
    
    // Generate Items
    const pool = [
        { name: "Vitality", desc: "+25 Max HP", cost: 10, type: 'hp' },
        { name: "Haste", desc: "+10% Move Speed", cost: 15, type: 'speed' },
        { name: "Power", desc: "+15% Damage", cost: 20, type: 'dmg' },
        { name: "Full Heal", desc: "Restore 100% HP", cost: 5, type: 'heal' }
    ];
    
    shopItems = pool; // Simplified for MVP

    // Show UI
    const modal = document.getElementById('shop-modal');
    modal.classList.add('active');
    
    const container = document.getElementById('shop-items-container');
    container.innerHTML = '';
    
    shopItems.forEach(item => {
        const div = document.createElement('div');
        div.className = 'shop-item';
        div.innerHTML = `
            <h4>${item.name}</h4>
            <p>${item.desc}</p>
            <div class="cost">${item.cost} Souls</div>
        `;
        div.onclick = () => buyItem(item);
        container.appendChild(div);
    });

    assets.sfxSlow.play();
}

function closeShop() {
    shopOpen = false;
    document.getElementById('shop-modal').classList.remove('active');
}

function buyItem(item) {
    if (player.souls >= item.cost) {
        player.souls -= item.cost;
        if (item.type === 'hp') { player.maxHp += 25; player.hp += 25; }
        if (item.type === 'heal') { player.hp = player.maxHp; }
        if (item.type === 'speed') { player.speedMult += 0.1; }
        if (item.type === 'dmg') { player.damageMult += 0.15; }
        closeShop();
    }
}

function loop(timestamp) {
    const dt = Math.min((timestamp - lastTime) / 1000, 0.1);
    lastTime = timestamp;

    resizeCanvas();
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // --- Logic ---
    
    // 1. Player Movement
    if (!player.dead && !shopOpen) {
        player.x += input.x * CONFIG.playerSpeed * player.speedMult * dt;
        player.y += input.y * CONFIG.playerSpeed * player.speedMult * dt;
        
        // World Boundary
        const dist = Math.sqrt(player.x*player.x + player.y*player.y);
        if (dist > 50000) {
             // Push back
             const angle = Math.atan2(player.y, player.x);
             player.x = Math.cos(angle) * 49990;
             player.y = Math.sin(angle) * 49990;
        }

        // Firing
        if (input.firing && timestamp - player.lastFire > CONFIG.fireRate * 1000) {
            player.lastFire = timestamp;
            const vx = input.aimX * CONFIG.bulletSpeed;
            const vy = input.aimY * CONFIG.bulletSpeed;
            
            // Create local projectile immediate for feel
            localProjectiles.push({
                x: player.x, y: player.y,
                vx: vx, vy: vy,
                life: 2.0,
                ownerId: gameState.myId
            });
            
            playSound(assets.sfxShoot, 0.2);

            broadcastEvent('fire', { x: player.x, y: player.y, vx, vy });
        }
    }

    // 1.5 Shop Cooldown / Logic
    if (shopOpen) {
        shopTimer -= dt;
        document.getElementById('shop-countdown').innerText = shopTimer.toFixed(1);
        if (shopTimer <= 0) closeShop();
    } else {
        if (player.shopCooldownTimer > 0) player.shopCooldownTimer -= dt;
    }

    // 2. Camera Follow
    // Soft lerp
    camera.x = lerp(camera.x, player.x - canvas.width / 2, 0.1);
    camera.y = lerp(camera.y, player.y - canvas.height / 2, 0.1);

    // 3. Update Networking
    updateMyPresence({
        x: player.x, y: player.y,
        hp: player.hp, maxHp: player.maxHp,
        dead: player.dead,
        shopOpen: shopOpen
    });

    // 4. Host Logic
    updateHostLogic(dt);

    // 5. Projectiles
    for (let i = localProjectiles.length - 1; i >= 0; i--) {
        const p = localProjectiles[i];
        p.life -= dt;
        
        // If shop is open for ME, do incoming projectiles slow? 
        // Prompt: "enemy movement, attack animations, and projectiles slow to 10%".
        // So yes, everything around me slows.
        let speedMod = 1.0;
        if (shopOpen && getDistance(p.x, p.y, player.x, player.y) < CONFIG.shopRadius) speedMod = 0.1;
        
        p.x += p.vx * dt * speedMod;
        p.y += p.vy * dt * speedMod;

        // Collision Logic
        if (p.ownerId === gameState.myId) {
            // Check collisions with Enemies (I own the shot, I calculate the hit)
            const enemies = gameState.enemies;
            let hit = false;
            for (const eid in enemies) {
                const e = enemies[eid];
                if (getDistance(p.x, p.y, e.x, e.y) < 30) {
                    // HIT!
                    hit = true;
                    broadcastEvent('hit', { x: p.x, y: p.y });
                    createExplosion(p.x, p.y, '#f00');
                    
                    if (isHost()) {
                        // If I am host, I apply damage directly
                        e.hp -= 20 * player.damageMult; // Base damage
                        if (e.hp <= 0) {
                            delete enemies[eid];
                            player.souls += 1; // Simplification: Killing blow gets soul
                        }
                        updateWorldState(enemies, gameState.wave);
                    } else {
                         // If I am client, I must tell host to damage enemy?
                         // WebSim constraint: updateRoomState merges keys. We can't do atomic decrement easily.
                         // Workaround: Send "damage_enemy" event. Host listens and applies.
                         // For MVP: We will allow any client to update the enemies object in RoomState (optimistic locking issue, but acceptable for this demo).
                         // Actually, RoomState object replacements are safe-ish.
                         const newEnemies = { ...gameState.enemies };
                         if (newEnemies[eid]) {
                             newEnemies[eid] = { ...newEnemies[eid], hp: newEnemies[eid].hp - (20 * player.damageMult) };
                             if (newEnemies[eid].hp <= 0) {
                                 newEnemies[eid] = null; // Delete
                                 player.souls += 1;
                             }
                             setRoomState({ enemies: newEnemies });
                         }
                    }
                    break;
                }
            }
            if (hit) localProjectiles.splice(i, 1);
        } else {
            // Check collision with ME (Other player shot me? Friendly fire off)
        }

        if (p.life <= 0) localProjectiles.splice(i, 1);
    }
    
    // Check Enemy Collisions with ME
    const enemies = gameState.enemies;
    for (const eid in enemies) {
        const e = enemies[eid];
        if (!e) continue;
        if (getDistance(e.x, e.y, player.x, player.y) < 30) {
            // Ouch
            if (!player.dead) {
                player.hp -= 0.5; // Constant drain on contact
                if (player.hp <= 0) {
                    player.hp = 0;
                    player.dead = true;
                    broadcastEvent('death', { x: player.x, y: player.y });
                }
            }
        }
    }

    // --- Rendering ---
    
    // World
    renderWorld(ctx, camera.x, camera.y, canvas.width, canvas.height);

    // Draw Time Dilation Bubble
    if (shopOpen) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(player.x - camera.x, player.y - camera.y, CONFIG.shopRadius, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(0, 200, 255, 0.1)";
        ctx.fill();
        ctx.strokeStyle = "#00e5ff";
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();
    }

    // Portal Logic
    const portalActive = gameState.wave % 3 === 0 && player.shopCooldownTimer <= 0 && !shopOpen;
    
    if (portalActive) {
        // Initialize portal location if not set
        if (!portalLoc) {
            // Spawn ~300px away in random direction or aim direction
            // Prefer aim direction so it appears on screen
            let angle = Math.atan2(input.aimY, input.aimX);
            if (input.aimX === 0 && input.aimY === 0) angle = Math.random() * Math.PI * 2;
            
            // Add slight variance
            angle += (Math.random() - 0.5) * 1.0;
            
            const dist = 300;
            portalLoc = {
                x: player.x + Math.cos(angle) * dist,
                y: player.y + Math.sin(angle) * dist
            };
        }

        // Render Portal
        ctx.save();
        ctx.translate(portalLoc.x - camera.x, portalLoc.y - camera.y);
        ctx.rotate(timestamp / 500);
        
        // Glow effect
        ctx.shadowBlur = 20;
        ctx.shadowColor = "gold";
        ctx.fillStyle = "#ffd700";
        ctx.fillRect(-25, -25, 50, 50);
        
        // Inner portal
        ctx.rotate(timestamp / -200);
        ctx.fillStyle = "#fff";
        ctx.fillRect(-10, -10, 20, 20);
        ctx.restore();

        // Guide Arrow (if offscreen)
        const screenX = portalLoc.x - camera.x;
        const screenY = portalLoc.y - camera.y;
        if (screenX < 0 || screenX > canvas.width || screenY < 0 || screenY > canvas.height) {
            const dx = portalLoc.x - player.x;
            const dy = portalLoc.y - player.y;
            const angle = Math.atan2(dy, dx);
            
            ctx.save();
            ctx.translate(player.x - camera.x, player.y - camera.y);
            ctx.rotate(angle);
            ctx.translate(60, 0); // Distance from player center
            
            ctx.fillStyle = "gold";
            ctx.beginPath();
            ctx.moveTo(0, -10);
            ctx.lineTo(15, 0);
            ctx.lineTo(0, 10);
            ctx.fill();
            ctx.restore();
        }

        // Check Collision
        if (getDistance(player.x, player.y, portalLoc.x, portalLoc.y) < 50) {
            triggerShop();
        }
    } else {
        portalLoc = null;
    }

    // Enemies
    for (const eid in enemies) {
        const e = enemies[eid];
        if (!e) continue;
        
        let sprite = assets.enemyBasic;
        if (e.type === 'fast') sprite = assets.enemyFast;
        if (e.type === 'elite') sprite = assets.enemyElite;

        drawSprite(ctx, sprite, e.x - camera.x, e.y - camera.y, 48, 0); // Rotation?
        
        // HP Bar
        const hpPct = e.hp / e.maxHp;
        ctx.fillStyle = 'red';
        ctx.fillRect(e.x - camera.x - 15, e.y - camera.y - 30, 30 * hpPct, 4);
    }

    // Peers
    for (const pid in gameState.peers) {
        const p = gameState.peers[pid];
        if (pid === gameState.myId) continue;
        if (p.dead) continue;
        
        const pImg = getPeerImage(p.avatarUrl);
        drawSprite(ctx, pImg, p.x - camera.x, p.y - camera.y, 48, 0);
        
        // Name
        ctx.fillStyle = "white";
        ctx.font = "12px Arial";
        ctx.textAlign = "center";
        ctx.fillText(p.name || "Unknown", p.x - camera.x, p.y - camera.y - 35);
        
        if (p.shopOpen) {
            ctx.beginPath();
            ctx.arc(p.x - camera.x, p.y - camera.y, CONFIG.shopRadius, 0, Math.PI * 2);
            ctx.strokeStyle = "rgba(0, 200, 255, 0.3)";
            ctx.stroke();
        }
    }

    // Me
    if (!player.dead) {
        const myImg = getPeerImage(gameState.peers[gameState.myId]?.avatarUrl);
        drawSprite(ctx, myImg, player.x - camera.x, player.y - camera.y, 48, 0);
    }

    // Projectiles
    localProjectiles.forEach(p => {
        ctx.save();
        ctx.translate(p.x - camera.x, p.y - camera.y);
        ctx.rotate(Math.atan2(p.vy, p.vx));
        ctx.drawImage(assets.projectile, -8, -8, 16, 16);
        ctx.restore();
    });

    // Particles
    for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        p.life -= dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        
        ctx.globalAlpha = p.life * 2;
        ctx.fillStyle = p.color;
        ctx.fillRect(p.x - camera.x, p.y - camera.y, 4, 4);
        ctx.globalAlpha = 1;

        if (p.life <= 0) particles.splice(i, 1);
    }

    // UI Update
    updateUI();

    requestAnimationFrame(loop);
}

function drawSprite(ctx, img, x, y, size, angle) {
    if (!img.complete) {
        ctx.fillStyle = 'purple';
        ctx.fillRect(x - size/2, y - size/2, size, size);
        return;
    }
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.drawImage(img, -size/2, -size/2, size, size);
    ctx.restore();
}

function updateUI() {
    document.getElementById('hp-text').innerText = `${Math.ceil(player.hp)}/${player.maxHp}`;
    document.getElementById('hp-fill').style.width = `${Math.max(0, (player.hp/player.maxHp)*100)}%`;
    document.getElementById('soul-count').innerText = player.souls;
    document.getElementById('wave-num').innerText = gameState.wave;
    document.getElementById('player-count').innerText = Object.keys(gameState.peers).length;

    // Wave Timer Calculation
    const elapsed = Date.now() - gameState.waveStart;
    let timerText = "";
    
    if (gameState.phase === 'active') {
        const remaining = Math.max(0, (45000 - elapsed) / 1000).toFixed(1);
        timerText = `SURVIVE: ${remaining}s`;
    } else {
        const remaining = Math.max(0, (10000 - elapsed) / 1000).toFixed(1);
        timerText = `REST: ${remaining}s`;
    }

    // Add timer to wave display or notification? 
    // Let's replace Wave Num with Wave + Timer
    document.getElementById('wave-num').innerHTML = `${gameState.wave} <span style="font-size:0.6em">(${timerText})</span>`;

    if (player.dead) {
        document.getElementById('notification-area').innerHTML = `<div class="notification">YOU DIED<br><small>Wait for reset</small></div>`;
    } else if (gameState.phase === 'rest') {
         document.getElementById('notification-area').innerHTML = `<div class="notification">WAVE COMPLETE<br><small>Prepare yourself...</small></div>`;
    } else if (player.shopCooldownTimer <= 0 && gameState.wave % 3 === 0 && !shopOpen) {
        document.getElementById('notification-area').innerHTML = `<div class="notification">PORTAL OPEN<br><small>Find the Gold Square</small></div>`;
    } else {
        document.getElementById('notification-area').innerHTML = '';
    }
}

function resizeCanvas() {
    if (canvas.width !== window.innerWidth || canvas.height !== window.innerHeight) {
        canvas.width = window.innerWidth;
        canvas.height = window.innerHeight;
    }
}

start();