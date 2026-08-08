const canvas = document.getElementById('gameCanvas');
const ctx = canvas.getContext('2d');

// --- GAME STATE ---
let gold = 100;
let startingGold = 100;          // Configurable desde el editor; se aplica al arrancar el nivel
let testModeUnlimitedGold = false; // Modo prueba: ignora costos, no gasta oro
let baseHp = 20;
let maxHp = 20;
let currentWaveIndex = 0;
let isPlaying = false;
let isGameOver = false;
let lastTime = 0;
let selectedSpot = null;
let gameSpeed = 1;

// Entidades
let enemies = [];
let towers = [];
let projectiles = [];
let particles = [];
let activeSpawnGroups = []; // "carriles" de spawn de la oleada actual, uno por grupo (cada uno con su ruta/delay/intervalo)
let waveActive = false;

// --- CONSTANTS & DATA ---
// Resolución de referencia del nivel: 16:9 landscape, pensada para pantalla de móvil horizontal
const CANVAS_W = 800;
const CANVAS_H = 450;

// Grilla del editor: tamaño de celda pensado para targets cómodos al tocar en móvil
const GRID_SIZE = 40;
// Ancho visual/de colisión del camino (igual que antes)
const PATH_WIDTH = 40;
// Margen extra (además del ancho del camino) que debe respetar un spot para no quedar pegado al camino
const NO_BUILD_MARGIN = 20;
const SPOT_RADIUS = 25;

// Rutas del nivel (multi-ruta). Cada ruta es su propio recorrido de waypoints,
// con su propio punto de llegada ("meta"), pero TODAS restan del mismo HP compartido (baseHp).
// El editor permite agregar/editar rutas; esto es solo el nivel de ejemplo por defecto.
let paths = [
    {
        id: 'ruta_a',
        name: 'Ruta A',
        color: '#38bdf8',
        points: [
            { x: -50, y: 110 },
            { x: 150, y: 110 },
            { x: 150, y: 340 },
            { x: 380, y: 340 },
            { x: 380, y: 190 },
            { x: 600, y: 190 } // Meta de la Ruta A
        ]
    },
    {
        id: 'ruta_b',
        name: 'Ruta B',
        color: '#f472b6',
        points: [
            { x: 680, y: -50 },
            { x: 680, y: 120 },
            { x: 480, y: 120 },
            { x: 480, y: 400 } // Meta de la Ruta B
        ]
    }
];

// Spots de construcción: ahora es una lista dinámica que arma el editor (colocación en grilla).
// Esta es solo la disposición de ejemplo por defecto; el editor puede agregar, mover o borrar spots.
let spots = [
    { x: 40, y: 240, radius: SPOT_RADIUS, tower: null },
    { x: 280, y: 240, radius: SPOT_RADIUS, tower: null },
    { x: 280, y: 400, radius: SPOT_RADIUS, tower: null },
    { x: 440, y: 40, radius: SPOT_RADIUS, tower: null },
    { x: 600, y: 40, radius: SPOT_RADIUS, tower: null },
    { x: 600, y: 400, radius: SPOT_RADIUS, tower: null }
];

// --- ESTADO DEL EDITOR ---
let editorMode = false;
let currentTool = 'select'; // 'select' | 'path' | 'spot' | 'delete'
let gridSnapEnabled = true;
let drawingPath = null;   // Ruta en construcción mientras currentTool === 'path'
let dragTarget = null;    // { kind: 'waypoint'|'spot', ref, index } - lo que se está arrastrando
let mouseCanvasPos = null;      // posición actual del mouse en coords del canvas (para previews del editor)
let pathHoverMagnetPoint = null; // punto existente al que "engancharía" el próximo click de la herramienta Ruta

// Datos de Torres (GDD Nivel 1)
// excludesTags: lista de tags que esta torre NO puede targetear (ni con splash).
// Sistema abierto: a futuro se pueden sumar modificadores de daño por tag (ver getDamageMultiplier).
const TOWER_TYPES = {
    rapida: { 
        name: "Figura de Acción", cost: 30, damage: 7, range: 100, // Daño reducido de 10 a 7
        fireRate: 2, color: '#3b82f6', projSpeed: 300, type: 'single', excludesTags: []
    },
    area: { 
        name: "Catapulta", cost: 70, damage: 20, range: 90, // Daño reducido de 30 a 20
        fireRate: 0.5, color: '#f97316', projSpeed: 200, type: 'splash', splashRadius: 60,
        excludesTags: ['flying'] // La catapulta no puede pegarle a voladores, ni siquiera de rebote (splash)
    },
    magica: { 
        name: "Linterna", cost: 60, damage: 35, range: 120, // Daño reducido de 50 a 35
        fireRate: 0.4, color: '#eab308', projSpeed: 400, type: 'single', excludesTags: []
    },
    melee: {
        name: "Fuerte", cost: 50, damage: 4, range: 80,
        fireRate: 0, color: '#8b5cf6', type: 'melee', soldiers: 2, soldierHp: 25, respawnTime: 5.0,
        excludesTags: ['flying'] // Los soldados no pueden bloquear (ni atacar) voladores
    },
    soporte: { 
        name: "Slime", cost: 60, damage: 0, range: 80, 
        fireRate: 0, color: '#22c55e', type: 'aura', slowPercent: 0.15, excludesTags: []
        // El aura de slow SÍ afecta a voladores (decisión de diseño), por eso no excluye tags.
    }
};

// Lista fija de tags conocidos por el sistema (para el checklist del editor de Enemigos).
// Para sumar una resistencia nueva a futuro, solo hace falta agregar una línea acá.
const KNOWN_TAGS = ['flying'];
const TAG_LABELS = { flying: '🦇 Volador' };

// % de reducción de daño por nivel de resistencia (0 = sin resistencia). Es GLOBAL:
// cambiar un valor acá afecta a todos los enemigos que tengan ese nivel asignado.
let RESISTANCE_LEVELS = { 1: 0.25, 2: 0.50, 3: 0.75 };

// Aplica la resistencia del enemigo a un daño crudo, devolviendo el daño final
function getDamageAfterResistance(enemy, rawDamage) {
    const reduction = RESISTANCE_LEVELS[enemy.resistance] || 0;
    return rawDamage * (1 - reduction);
}

// ¿Puede esta torre targetear/dañar a este enemigo? Chequea los tags del enemigo contra
// la lista de exclusión de la torre. Sistema genérico: agregar una nueva resistencia a
// futuro es solo agregar un tag nuevo, no hace falta tocar esta función.
function canTarget(towerData, enemy) {
    if (!towerData.excludesTags || towerData.excludesTags.length === 0) return true;
    return !enemy.tags.some(tag => towerData.excludesTags.includes(tag));
}

// Datos de Enemigos (GDD)
// tags: array abierto de etiquetas (hoy solo 'flying', pero es extensible a futuro:
// 'armored', 'blindado', etc. sin tener que cambiar la estructura).
const ENEMY_TYPES = {
    rastrero: { name: "Sombra Rastreadora", hp: 45, speed: 55, reward: 2, radius: 12, color: '#4c1d95', tags: [], meleeDamage: 5, baseDamage: 1, resistance: 1 }, // Velocidad subida de 45 a 55
    veloz: { name: "Sombra Veloz", hp: 22, speed: 100, reward: 1, radius: 9, color: '#be123c', tags: [], meleeDamage: 5, baseDamage: 1, resistance: 0 }, // Velocidad subida de 85 a 100
    volador: { name: "Pesadilla Alada", hp: 18, speed: 70, reward: 2, radius: 10, color: '#7c3aed', tags: ['flying'], meleeDamage: 5, baseDamage: 1, resistance: 0 }
};

// Oleadas (6 Olas para Tutorial)
// Cada oleada es una lista de GRUPOS que corren en paralelo, cada uno con su propia
// ruta (pathId), su propio delay de arranque (startDelay, en segundos desde que
// empieza la oleada) y su propio intervalo de spawn. Así una oleada puede entrar por
// varias rutas a la vez, con desfasajes configurables entre ellas.
const WAVES = [
    { groups: [
        { pathId: 'ruta_a', type: 'rastrero', count: 5, interval: 2.0, startDelay: 0 }
    ]},
    { groups: [
        { pathId: 'ruta_a', type: 'rastrero', count: 8, interval: 1.2, startDelay: 0 },
        { pathId: 'ruta_b', type: 'rastrero', count: 4, interval: 1.2, startDelay: 4 }
    ]},
    { groups: [
        { pathId: 'ruta_a', type: 'rastrero', count: 5, interval: 1.0, startDelay: 0 },
        { pathId: 'ruta_b', type: 'veloz', count: 5, interval: 1.0, startDelay: 2 }
    ]},
    { groups: [
        { pathId: 'ruta_a', type: 'rastrero', count: 10, interval: 0.6, startDelay: 0 },
        { pathId: 'ruta_b', type: 'rastrero', count: 5, interval: 0.6, startDelay: 3 }
    ]},
    { groups: [
        { pathId: 'ruta_a', type: 'veloz', count: 6, interval: 0.5, startDelay: 0 },
        { pathId: 'ruta_b', type: 'volador', count: 6, interval: 0.6, startDelay: 1 }
    ]},
    { groups: [
        { pathId: 'ruta_a', type: 'rastrero', count: 10, interval: 0.5, startDelay: 0 },
        { pathId: 'ruta_b', type: 'veloz', count: 8, interval: 0.4, startDelay: 2 },
        { pathId: 'ruta_a', type: 'volador', count: 5, interval: 0.5, startDelay: 6 }
    ]}
];

function updateUI() {
    document.getElementById('gold-display').innerText = testModeUnlimitedGold ? '∞' : Math.floor(gold);
    document.getElementById('hp-display').innerText = `${Math.max(0, baseHp)} / ${maxHp}`;
    document.getElementById('wave-display').innerText = `${Math.min(currentWaveIndex + 1, WAVES.length)} / ${WAVES.length}`;
    
    // Update build menu costs
    const btns = document.querySelectorAll('.build-btn');
    btns.forEach(btn => {
        const type = btn.getAttribute('data-type');
        if (testModeUnlimitedGold || gold >= TOWER_TYPES[type].cost) {
            btn.classList.remove('disabled');
        } else {
            btn.classList.add('disabled');
        }
    });
}

function spawnFloatingText(x, y, text, color) {
    particles.push({
        x: x, y: y, text: text, color: color,
        life: 1.0, maxLife: 1.0, type: 'text'
    });
}

function spawnExplosion(x, y, radius, color) {
    particles.push({
        x: x, y: y, radius: radius, currentRadius: 0,
        color: color, life: 0.3, maxLife: 0.3, type: 'splash'
    });
}

// Tooltip logic
function showTooltip(text, e) {
    const tooltip = document.getElementById('tooltip');
    tooltip.innerHTML = text;
    tooltip.style.display = 'block';
    tooltip.style.left = (e.pageX + 15) + 'px';
    tooltip.style.top = (e.pageY + 15) + 'px';
}
function hideTooltip() {
    document.getElementById('tooltip').style.display = 'none';
}
document.addEventListener('mousemove', (e) => {
    const tooltip = document.getElementById('tooltip');
    if(tooltip.style.display === 'block') {
        tooltip.style.left = (e.pageX + 15) + 'px';
        tooltip.style.top = (e.pageY + 15) + 'px';
    }
});

// Distancia de un punto a un segmento (p1-p2). Base para varias validaciones geométricas.
function distToSegment(px, py, p1, p2) {
    const l2 = Math.pow(p2.x - p1.x, 2) + Math.pow(p2.y - p1.y, 2);
    if (l2 === 0) return Math.hypot(px - p1.x, py - p1.y);

    let t = ((px - p1.x) * (p2.x - p1.x) + (py - p1.y) * (p2.y - p1.y)) / l2;
    t = Math.max(0, Math.min(1, t));

    const projX = p1.x + t * (p2.x - p1.x);
    const projY = p1.y + t * (p2.y - p1.y);
    return Math.hypot(px - projX, py - projY);
}

// Función auxiliar para encontrar el punto más cercano entre TODAS las rutas
// (usada para el rally point de la torre Melee, que no pertenece a ninguna ruta en particular)
function getClosestPointOnAnyPath(px, py) {
    let closest = { x: px, y: py };
    let minDist = Infinity;
    for (const pathObj of paths) {
        const pts = pathObj.points;
        for (let i = 0; i < pts.length - 1; i++) {
            const p1 = pts[i];
            const p2 = pts[i + 1];
            const l2 = Math.pow(p2.x - p1.x, 2) + Math.pow(p2.y - p1.y, 2);
            if (l2 === 0) continue;

            let t = ((px - p1.x) * (p2.x - p1.x) + (py - p1.y) * (p2.y - p1.y)) / l2;
            t = Math.max(0, Math.min(1, t));
            const projX = p1.x + t * (p2.x - p1.x);
            const projY = p1.y + t * (p2.y - p1.y);
            const dist = Math.hypot(px - projX, py - projY);

            if (dist < minDist) {
                minDist = dist;
                closest = { x: projX, y: projY };
            }
        }
    }
    return closest;
}

// ¿Este punto está demasiado cerca de alguna ruta? (para no dejar poner spots encima del camino)
function isPositionNearAnyPath(x, y, minDist) {
    for (const pathObj of paths) {
        const pts = pathObj.points;
        for (let i = 0; i < pts.length - 1; i++) {
            if (distToSegment(x, y, pts[i], pts[i + 1]) < minDist) return true;
        }
    }
    return false;
}

// Ajusta una coordenada a la grilla del editor
function snapToGrid(x, y) {
    return {
        x: Math.round(x / GRID_SIZE) * GRID_SIZE,
        y: Math.round(y / GRID_SIZE) * GRID_SIZE
    };
}

// Radio (en px del canvas) dentro del cual un click/hover "engancha" a un punto ya existente
const MAGNET_SNAP_RADIUS = 15;

// Busca el waypoint existente más cercano (de cualquier ruta ya guardada, o de la ruta
// que se está dibujando ahora mismo) para poder terminar una ruta nueva EXACTAMENTE
// en el mismo punto que otra (por ejemplo, compartir meta).
function findMagnetPoint(x, y) {
    let closest = null;
    let minDist = MAGNET_SNAP_RADIUS;

    for (const pathObj of paths) {
        for (const p of pathObj.points) {
            const d = Math.hypot(x - p.x, y - p.y);
            if (d < minDist) { minDist = d; closest = p; }
        }
    }
    if (drawingPath) {
        for (const p of drawingPath.points) {
            const d = Math.hypot(x - p.x, y - p.y);
            if (d < minDist) { minDist = d; closest = p; }
        }
    }
    return closest ? { x: closest.x, y: closest.y } : null;
}

// ¿Se puede colocar un spot en esta posición? (no pisa ninguna ruta, no se superpone con otro spot)
function isSpotPositionValid(x, y, ignoreSpot) {
    const minDistFromPath = PATH_WIDTH / 2 + NO_BUILD_MARGIN + SPOT_RADIUS;
    if (isPositionNearAnyPath(x, y, minDistFromPath)) return false;

    for (const s of spots) {
        if (s === ignoreSpot) continue;
        if (Math.hypot(s.x - x, s.y - y) < SPOT_RADIUS * 2) return false;
    }
    return true;
}

class Soldier {
    constructor(x, y, data, rallyPoint) {
        // Dispersión ligera para que no se amontonen en el mismo pixel exacto
        this.x = rallyPoint.x + (Math.random() - 0.5) * 20;
        this.y = rallyPoint.y + (Math.random() - 0.5) * 20;
        this.hp = data.soldierHp;
        this.maxHp = data.soldierHp;
        this.damage = data.damage;
        this.attackTimer = 1.0; // Ataca 1 vez por segundo
        this.engagedEnemy = null;
        this.radius = 8;
    }

    update(dt) {
        if (this.hp <= 0) {
            if (this.engagedEnemy) this.engagedEnemy.blockedBy = null;
            return;
        }
        if (this.engagedEnemy) {
            if (this.engagedEnemy.hp <= 0) {
                this.engagedEnemy = null;
            } else {
                this.attackTimer -= dt;
                if (this.attackTimer <= 0) {
                    const dmgToEnemy = getDamageAfterResistance(this.engagedEnemy, this.damage);
                    this.engagedEnemy.hp -= dmgToEnemy;
                    this.attackTimer = 1.0; // reset cooldown
                    spawnFloatingText(this.engagedEnemy.x, this.engagedEnemy.y, `-${Math.round(dmgToEnemy)}`, '#fff');
                    
                    if (this.engagedEnemy.hp <= 0) {
                        gold += this.engagedEnemy.reward;
                        spawnFloatingText(this.engagedEnemy.x, this.engagedEnemy.y, `+${this.engagedEnemy.reward} oro`, "#fbbf24");
                        updateUI();
                    }
                }
            }
        }
    }

    draw(ctx) {
        if (this.hp <= 0) return;
        
        // Cuerpo del Soldadito
        ctx.fillStyle = '#8b5cf6'; 
        ctx.fillRect(this.x - 5, this.y - 10, 10, 14);
        
        // Casco/Cabeza
        ctx.fillStyle = '#a78bfa';
        ctx.fillRect(this.x - 4, this.y - 14, 8, 4);
        
        // Barra de HP del soldado
        if (this.hp < this.maxHp) {
            ctx.fillStyle = '#f00';
            ctx.fillRect(this.x - 6, this.y - 18, 12, 3);
            ctx.fillStyle = '#0f0';
            ctx.fillRect(this.x - 6, this.y - 18, 12 * (this.hp / this.maxHp), 3);
        }
    }
}

class Enemy {
    constructor(type, pathPoints) {
        const data = ENEMY_TYPES[type];
        this.type = type;
        // Cada enemigo sigue la ruta específica por la que fue generado (multi-ruta, HP compartido)
        this.pathPoints = pathPoints;
        this.x = this.pathPoints[0].x;
        this.y = this.pathPoints[0].y;
        this.hp = data.hp;
        this.maxHp = data.hp;
        this.baseSpeed = data.speed;
        this.radius = data.radius;
        this.reward = data.reward;
        this.color = data.color;
        this.tags = data.tags || [];
        this.meleeDamage = data.meleeDamage ?? 5;
        this.baseDamage = data.baseDamage ?? 1;
        this.resistance = data.resistance || 0;
        
        this.pathIndex = 0;
        this.distanceTravelled = 0; // For targeting priority
    }

    update(dt) {
        if (this.hp <= 0) return;

        // Apply Aura modifiers
        let currentSpeed = this.baseSpeed;
        let inAura = false;
        
        for (let t of towers) {
            if (t.data.type === 'aura') {
                const dist = Math.hypot(this.x - t.x, this.y - t.y);
                if (dist <= t.data.range) {
                    currentSpeed *= (1 - t.data.slowPercent);
                    inAura = true;
                }
            }
        }
        this.isSlowed = inAura;

        // Si está bloqueado por un soldado, no avanza y entra en combate
        if (this.blockedBy) {
            if (this.blockedBy.hp <= 0) {
                this.blockedBy = null; // Soldado murió, libre para avanzar
            } else {
                // El enemigo ataca al soldado
                this.attackTimer = (this.attackTimer || 1.0) - dt;
                if (this.attackTimer <= 0) {
                    this.blockedBy.hp -= this.meleeDamage; // Daño a soldados, propio de este tipo de enemigo
                    this.attackTimer = 1.0;
                    spawnFloatingText(this.blockedBy.x, this.blockedBy.y, `-${this.meleeDamage}`, '#f00');
                }
                return; // INTERRUMPE EL MOVIMIENTO MIENTRAS ESTÉ BLOQUEADO
            }
        }

        // Revisar si colisiona con un soldado libre (los voladores ignoran completamente al Fuerte)
        if (!this.blockedBy && canTarget(TOWER_TYPES.melee, this)) {
            for (let t of towers) {
                if (t.data.type === 'melee') {
                    for (let s of t.soldiers) {
                        if (s.hp > 0 && !s.engagedEnemy) {
                            const dist = Math.hypot(this.x - s.x, this.y - s.y);
                            if (dist < this.radius + s.radius + 5) {
                                // ¡Colisión! Se bloquean mutuamente
                                this.blockedBy = s;
                                s.engagedEnemy = this;
                                break;
                            }
                        }
                    }
                }
                if (this.blockedBy) break;
            }
        }

        // Movement (siguiendo la ruta propia de este enemigo)
        const target = this.pathPoints[this.pathIndex + 1];
        if (!target) return; // Reached end

        const dx = target.x - this.x;
        const dy = target.y - this.y;
        const distToTarget = Math.hypot(dx, dy);
        
        const moveDist = currentSpeed * dt;

        if (distToTarget <= moveDist) {
            // Reached waypoint
            this.x = target.x;
            this.y = target.y;
            this.distanceTravelled += distToTarget;
            this.pathIndex++;
            if (this.pathIndex >= this.pathPoints.length - 1) {
                // Llegó a la meta de SU ruta. baseHp es compartido entre todas las rutas.
                this.hp = 0;
                baseHp -= this.baseDamage;
                spawnFloatingText(this.x, this.y - 20, `-${this.baseDamage} HP`, "#ef4444");
                updateUI();
                if (baseHp <= 0 && !isGameOver) {
                    gameOver();
                }
            }
        } else {
            // Move towards waypoint
            this.x += (dx / distToTarget) * moveDist;
            this.y += (dy / distToTarget) * moveDist;
            this.distanceTravelled += moveDist;
        }
    }

    draw(ctx) {
        if (this.hp <= 0) return;

        // Sombra en el piso para voladores (da sensación de que vuelan por encima del camino)
        if (this.tags.includes('flying')) {
            ctx.beginPath();
            ctx.ellipse(this.x, this.y + this.radius * 0.9, this.radius * 0.8, this.radius * 0.3, 0, 0, Math.PI*2);
            ctx.fillStyle = 'rgba(0,0,0,0.35)';
            ctx.fill();
        }

        // Shadow/glow if slowed
        if (this.isSlowed) {
            ctx.beginPath();
            ctx.arc(this.x, this.y, this.radius + 4, 0, Math.PI*2);
            ctx.fillStyle = 'rgba(34, 197, 94, 0.4)'; // Green slime
            ctx.fill();
        }

        // Body
        ctx.beginPath();
        ctx.arc(this.x, this.y, this.radius, 0, Math.PI*2);
        ctx.fillStyle = this.color;
        ctx.fill();
        
        // Eyes (scary)
        ctx.fillStyle = '#fff';
        ctx.beginPath(); ctx.arc(this.x - 3, this.y - 2, 2, 0, Math.PI*2); ctx.fill();
        ctx.beginPath(); ctx.arc(this.x + 3, this.y - 2, 2, 0, Math.PI*2); ctx.fill();
        ctx.fillStyle = '#f00';
        ctx.beginPath(); ctx.arc(this.x - 3, this.y - 2, 1, 0, Math.PI*2); ctx.fill();
        ctx.beginPath(); ctx.arc(this.x + 3, this.y - 2, 1, 0, Math.PI*2); ctx.fill();

        // HP Bar
        if (this.hp < this.maxHp) {
            const barW = 20;
            ctx.fillStyle = 'rgba(0,0,0,0.5)';
            ctx.fillRect(this.x - barW/2, this.y - this.radius - 8, barW, 4);
            ctx.fillStyle = this.hp/this.maxHp > 0.3 ? '#22c55e' : '#ef4444';
            ctx.fillRect(this.x - barW/2, this.y - this.radius - 8, barW * (this.hp/this.maxHp), 4);
        }
    }
}

class Tower {
    constructor(spot, typeKey) {
        this.spot = spot;
        this.x = spot.x;
        this.y = spot.y;
        this.typeKey = typeKey;
        this.data = TOWER_TYPES[typeKey];
        
        this.cooldown = 1 / (this.data.fireRate || 1);
        this.timer = 0;
        this.angle = 0;

        if (this.data.type === 'melee') {
            this.rallyPoint = getClosestPointOnAnyPath(this.x, this.y);
            this.soldiers = [];
            this.respawnTimer = 0;
        }
    }

    update(dt) {
        if (this.data.type === 'aura') {
            this.angle += dt; // Just spin the slime slightly for visual effect
            return; 
        }

        if (this.data.type === 'melee') {
            // Limpiar soldados caídos
            this.soldiers = this.soldiers.filter(s => s.hp > 0);
            
            // Lógica de Reposición
            if (this.soldiers.length < this.data.soldiers) {
                this.respawnTimer -= dt;
                if (this.respawnTimer <= 0) {
                    this.soldiers.push(new Soldier(this.x, this.y, this.data, this.rallyPoint));
                    this.respawnTimer = this.data.respawnTime;
                }
            }
            
            // Actualizar soldados en campo
            for (let s of this.soldiers) s.update(dt);
            return;
        }

        this.timer -= dt;
        
        // Find target (furthest along path, respetando exclusiones por tag)
        let target = null;
        let maxDist = -1;
        
        for (let e of enemies) {
            if (!canTarget(this.data, e)) continue;
            const d = Math.hypot(e.x - this.x, e.y - this.y);
            if (d <= this.data.range && e.distanceTravelled > maxDist) {
                target = e;
                maxDist = e.distanceTravelled;
            }
        }

        if (target) {
            // Aim
            this.angle = Math.atan2(target.y - this.y, target.x - this.x);
            
            // Shoot
            if (this.timer <= 0) {
                this.timer = this.cooldown;
                projectiles.push(new Projectile(this.x, this.y, target, this.data));
            }
        }
    }

    draw(ctx) {
        // Range indicator (subtle)
        ctx.beginPath();
        ctx.arc(this.x, this.y, this.data.range, 0, Math.PI*2);
        ctx.fillStyle = this.data.type === 'aura' ? 'rgba(34, 197, 94, 0.1)' : 'rgba(255, 255, 255, 0.03)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
        ctx.stroke();

        ctx.save();
        ctx.translate(this.x, this.y);
        
        // Base box
        ctx.fillStyle = '#8B5A2B'; // Carton
        ctx.fillRect(-15, -15, 30, 30);
        ctx.strokeStyle = '#5c3a18';
        ctx.strokeRect(-15, -15, 30, 30);

        ctx.rotate(this.angle);

        // Tower Graphic based on type
        ctx.fillStyle = this.data.color;
        if (this.typeKey === 'rapida') {
            // Action figure / gun
            ctx.beginPath(); ctx.arc(0, 0, 10, 0, Math.PI*2); ctx.fill(); // Head
            ctx.fillStyle = '#93c5fd'; ctx.fillRect(0, -4, 15, 8); // Gun barrel
        } else if (this.typeKey === 'area') {
            // Catapult
            ctx.beginPath(); ctx.arc(0, 0, 12, 0, Math.PI*2); ctx.fill();
            ctx.fillStyle = '#fdba74'; ctx.fillRect(0, -6, 18, 12);
            ctx.fillStyle = '#333'; ctx.beginPath(); ctx.arc(14, 0, 5, 0, Math.PI*2); ctx.fill(); // Payload
        } else if (this.typeKey === 'magica') {
            // Flashlight
            ctx.beginPath(); ctx.moveTo(-10, -10); ctx.lineTo(15, -5); ctx.lineTo(15, 5); ctx.lineTo(-10, 10); ctx.fill();
            ctx.fillStyle = 'rgba(253, 224, 71, 0.5)'; // light beam
            ctx.beginPath(); ctx.moveTo(15, -5); ctx.lineTo(30, -15); ctx.lineTo(30, 15); ctx.lineTo(15, 5); ctx.fill();
        } else if (this.typeKey === 'soporte') {
            // Slime bucket (doesn't rotate much, just bubbles)
            ctx.beginPath();
            ctx.arc(0, 0, 12 + Math.sin(this.angle*5)*2, 0, Math.PI*2);
            ctx.fill();
            ctx.fillStyle = 'rgba(74, 222, 128, 0.5)';
            ctx.beginPath(); ctx.arc(5, 5, 4, 0, Math.PI*2); ctx.fill();
            ctx.beginPath(); ctx.arc(-5, -3, 3, 0, Math.PI*2); ctx.fill();
        } else if (this.typeKey === 'melee') {
            // Fuerte de madera (Caja de soldaditos)
            ctx.fillStyle = '#8b5cf6'; // Morado / Azul fuerte
            ctx.fillRect(-12, -12, 24, 24);
            ctx.fillStyle = '#ddd'; // Almenas / Techo
            ctx.fillRect(-6, -6, 12, 12);
        }

        ctx.restore();

        // Dibujar soldados de forma independiente a la rotación del edificio
        if (this.typeKey === 'melee') {
            for (let s of this.soldiers) s.draw(ctx);
        }
    }
}

class Projectile {
    constructor(x, y, target, towerData) {
        this.x = x;
        this.y = y;
        this.target = target;
        this.data = towerData;
        this.speed = towerData.projSpeed;
        this.active = true;
    }

    update(dt) {
        if (!this.active) return;
        
        // Homing logic (for simplicity, projectiles track target)
        if (this.target.hp <= 0) {
            // If target dies, fly to its last known pos
        }

        const dx = this.target.x - this.x;
        const dy = this.target.y - this.y;
        const dist = Math.hypot(dx, dy);

        if (dist < 10) {
            this.hit();
        } else {
            const moveDist = this.speed * dt;
            this.x += (dx / dist) * moveDist;
            this.y += (dy / dist) * moveDist;
        }
    }

    hit() {
        this.active = false;

        if (this.data.type === 'splash') {
            // Area damage (respeta exclusiones por tag: ej. la Catapulta no golpea voladores ni de rebote)
            spawnExplosion(this.x, this.y, this.data.splashRadius, this.data.color);
            for (let e of enemies) {
                if (canTarget(this.data, e) && Math.hypot(e.x - this.x, e.y - this.y) <= this.data.splashRadius) {
                    this.damageEnemy(e);
                }
            }
        } else {
            // Single target
            this.damageEnemy(this.target);
            // Small impact visual
            spawnExplosion(this.x, this.y, 10, this.data.color);
        }
    }

    damageEnemy(e) {
        if (e.hp <= 0) return;
        e.hp -= getDamageAfterResistance(e, this.data.damage);
        if (e.hp <= 0) {
            gold += e.reward;
            spawnFloatingText(e.x, e.y, `+${e.reward} oro`, "#fbbf24");
            updateUI();
        }
    }

    draw(ctx) {
        if (!this.active) return;
        ctx.fillStyle = this.data.color;
        ctx.beginPath();
        ctx.arc(this.x, this.y, 4, 0, Math.PI*2);
        ctx.fill();
    }
}

function update(dt) {
    if (!isPlaying || isGameOver) return;

    // Wave Management: cada grupo activo corre su propio carril de spawn en paralelo
    if (waveActive) {
        let anyGroupPending = false;

        for (const group of activeSpawnGroups) {
            if (group.remaining <= 0) continue;
            if (!ENEMY_TYPES[group.type]) { group.remaining = 0; continue; } // tipo borrado desde el editor: se descarta el grupo
            anyGroupPending = true;

            group.timer -= dt;
            if (group.timer <= 0) {
                const spawnPath = paths.find(p => p.id === group.pathId) || paths[0];
                if (spawnPath) {
                    enemies.push(new Enemy(group.type, spawnPath.points));
                    group.remaining--;
                    group.timer = group.interval;
                } else {
                    group.remaining = 0; // No hay ninguna ruta disponible: se descarta el grupo
                }
            }
        }

        if (!anyGroupPending && enemies.length === 0) {
            // Wave Cleared
            waveActive = false;
            currentWaveIndex++;
            if (currentWaveIndex >= WAVES.length) {
                winGame();
            } else {
                document.getElementById('btn-next-wave').classList.remove('hidden');
                gold += 20; // Clear wave bonus
                spawnFloatingText(400, 100, "¡Oleada Superada! +20 Oro", "#fbbf24");
                updateUI();
            }
        }
    } else {
        // Las oleadas ya NO arrancan solas: se espera a que el jugador
        // presione el botón "¡Comenzar Oleada!" (ver listener de btn-next-wave).
    }

    // Update entities
    for (let i = enemies.length - 1; i >= 0; i--) {
        enemies[i].update(dt);
        if (enemies[i].hp <= 0) {
            enemies.splice(i, 1);
        }
    }

    for (let t of towers) t.update(dt);

    for (let i = projectiles.length - 1; i >= 0; i--) {
        projectiles[i].update(dt);
        if (!projectiles[i].active) projectiles.splice(i, 1);
    }

    for (let i = particles.length - 1; i >= 0; i--) {
        let p = particles[i];
        p.life -= dt;
        if (p.type === 'text') {
            p.y -= 20 * dt; // float up
        } else if (p.type === 'splash') {
            p.currentRadius = (1 - (p.life / p.maxLife)) * p.radius;
        }
        
        if (p.life <= 0) particles.splice(i, 1);
    }
}

function draw() {
    // Clear background
    ctx.fillStyle = '#2a2a4a';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Draw Grid (siempre sutil de fondo; más marcada en modo editor para guiar el snap)
    ctx.strokeStyle = editorMode ? 'rgba(255,255,255,0.08)' : 'rgba(255,255,255,0.02)';
    ctx.lineWidth = 1;
    for(let i=0; i<CANVAS_W; i+=GRID_SIZE) { ctx.beginPath(); ctx.moveTo(i,0); ctx.lineTo(i,CANVAS_H); ctx.stroke(); }
    for(let i=0; i<CANVAS_H; i+=GRID_SIZE) { ctx.beginPath(); ctx.moveTo(0,i); ctx.lineTo(CANVAS_W,i); ctx.stroke(); }

    // Draw Paths (Blanket/Carpet) - una por ruta. En juego todas se ven igual (mismo color de "camino");
    // en modo editor se tiñen con el color propio de cada ruta para poder distinguirlas.
    for (const pathObj of paths) {
        const pts = pathObj.points;
        ctx.strokeStyle = editorMode ? pathObj.color : '#475569';
        ctx.lineWidth = PATH_WIDTH;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.globalAlpha = editorMode ? 0.85 : 1;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.stroke();
        ctx.globalAlpha = 1;

        // En modo editor, marcar los waypoints para poder arrastrarlos/borrarlos
        if (editorMode) {
            for (let i = 0; i < pts.length; i++) {
                ctx.fillStyle = (i === 0) ? '#22c55e' : (i === pts.length - 1) ? '#ef4444' : '#fff';
                ctx.beginPath();
                ctx.arc(pts[i].x, pts[i].y, 6, 0, Math.PI*2);
                ctx.fill();
                ctx.strokeStyle = '#000';
                ctx.lineWidth = 1;
                ctx.stroke();
            }
        }

        // Meta (cama) de esta ruta, dibujada en su propio punto de llegada — el HP sigue siendo compartido
        const metaPoint = pts[pts.length - 1];
        ctx.fillStyle = '#1e3a8a';
        ctx.beginPath();
        ctx.roundRect(metaPoint.x - 30, metaPoint.y - 35, 60, 70, 8);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.beginPath();
        ctx.roundRect(metaPoint.x - 22, metaPoint.y - 28, 44, 16, 4);
        ctx.fill();
    }

    // Ruta en construcción (mientras se usa la herramienta "Ruta" en el editor)
    if (editorMode && drawingPath && drawingPath.points.length > 0) {
        const pts = drawingPath.points;
        ctx.strokeStyle = drawingPath.color;
        ctx.lineWidth = 4;
        ctx.setLineDash([6, 6]);
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.stroke();
        ctx.setLineDash([]);
        for (const p of pts) {
            ctx.fillStyle = drawingPath.color;
            ctx.beginPath();
            ctx.arc(p.x, p.y, 5, 0, Math.PI*2);
            ctx.fill();
        }
    }

    // Preview: línea punteada desde el último punto dibujado hasta donde caería el próximo click
    if (editorMode && currentTool === 'path' && drawingPath && drawingPath.points.length > 0 && mouseCanvasPos) {
        const last = drawingPath.points[drawingPath.points.length - 1];
        const nextPoint = pathHoverMagnetPoint || applyGridSnap(mouseCanvasPos.x, mouseCanvasPos.y);
        ctx.strokeStyle = 'rgba(255,255,255,0.4)';
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(last.x, last.y);
        ctx.lineTo(nextPoint.x, nextPoint.y);
        ctx.stroke();
        ctx.setLineDash([]);
    }

    // Resaltar en amarillo el punto existente al que se "engancharía" el próximo click (snap magnético)
    if (editorMode && currentTool === 'path' && pathHoverMagnetPoint) {
        ctx.strokeStyle = '#facc15';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(pathHoverMagnetPoint.x, pathHoverMagnetPoint.y, 12, 0, Math.PI * 2);
        ctx.stroke();
    }

    // Halo de "no construir" alrededor de todas las rutas, visible solo con la herramienta Spot activa
    if (editorMode && currentTool === 'spot') {
        const haloWidth = PATH_WIDTH + NO_BUILD_MARGIN * 2 + SPOT_RADIUS * 2;
        ctx.strokeStyle = 'rgba(239, 68, 68, 0.35)';
        ctx.lineWidth = haloWidth;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (const pathObj of paths) {
            const pts = pathObj.points;
            ctx.beginPath();
            ctx.moveTo(pts[0].x, pts[0].y);
            for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
            ctx.stroke();
        }
    }

    // Draw Spots
    for (let s of spots) {
        if (!s.tower) {
            ctx.fillStyle = 'rgba(255,255,255,0.1)';
            ctx.strokeStyle = 'rgba(255,255,255,0.3)';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(s.x, s.y, s.radius, 0, Math.PI*2);
            ctx.fill();
            ctx.stroke();
            // Highlight if selected
            if (selectedSpot === s) {
                ctx.strokeStyle = '#fbbf24';
                ctx.lineWidth = 4;
                ctx.stroke();
            }
        } else if (editorMode) {
            // En editor, mostrar el spot igual aunque tenga torre puesta, para poder borrarlo/moverlo
            ctx.strokeStyle = 'rgba(255,255,255,0.4)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.arc(s.x, s.y, s.radius, 0, Math.PI*2);
            ctx.stroke();
        }
    }

    // Draw Entities
    for (let t of towers) t.draw(ctx);
    for (let e of enemies) e.draw(ctx);
    for (let p of projectiles) p.draw(ctx);

    // Draw Particles
    for (let p of particles) {
        ctx.save();
        if (p.type === 'text') {
            ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
            ctx.fillStyle = p.color;
            ctx.font = 'bold 16px Nunito';
            ctx.textAlign = 'center';
            ctx.fillText(p.text, p.x, p.y);
        } else if (p.type === 'splash') {
            ctx.globalAlpha = Math.max(0, p.life / p.maxLife) * 0.5;
            ctx.fillStyle = p.color;
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.currentRadius, 0, Math.PI*2);
            ctx.fill();
        }
        ctx.restore();
    }
}

function loop(timestamp) {
    if (!lastTime) lastTime = timestamp;
    const dt = (timestamp - lastTime) / 1000; // in seconds
    lastTime = timestamp;

    // Cap dt to prevent huge jumps if tab was inactive
    update(Math.min(dt, 0.1) * gameSpeed);
    draw();

    requestAnimationFrame(loop);
}

function startWave() {
    if (currentWaveIndex >= WAVES.length || waveActive) return;

    // Cada grupo de la oleada corre en su propio "carril": su propia cuenta regresiva
    // inicial (startDelay) y su propio intervalo de spawn, todos en paralelo.
    activeSpawnGroups = WAVES[currentWaveIndex].groups.map(g => ({
        ...g,
        remaining: g.count,
        timer: g.startDelay || 0
    }));
    waveActive = true;
    
    document.getElementById('btn-next-wave').classList.add('hidden');
    spawnFloatingText(400, 300, `¡Oleada ${currentWaveIndex + 1}!`, "#fff");
    updateUI();
}

function gameOver() {
    isGameOver = true;
    document.getElementById('game-over').classList.remove('hidden');
    document.getElementById('game-over').style.display = 'flex';
}

function winGame() {
    isGameOver = true;
    let stars = "★☆☆";
    if (baseHp === maxHp) stars = "★★★";
    else if (baseHp >= maxHp / 2) stars = "★★☆";
    
    document.getElementById('stars-display').innerText = stars;
    document.getElementById('victory').classList.remove('hidden');
    document.getElementById('victory').style.display = 'flex';
}

// Interaction (modo Juego)
canvas.addEventListener('click', (e) => {
    if (editorMode) return; // en modo editor, el click lo maneja handleEditorClick
    if (isGameOver || !isPlaying) return;

    const { clickX, clickY } = getCanvasCoords(e);

    // Check Spots
    selectedSpot = null;
    hideBuildMenu();

    for (let s of spots) {
        if (!s.tower) {
            const dist = Math.hypot(clickX - s.x, clickY - s.y);
            if (dist <= s.radius) {
                selectedSpot = s;
                showBuildMenu(e.clientX, e.clientY);
                break;
            }
        }
    }
});

// Convierte coordenadas de pantalla a coordenadas del canvas (respeta el escalado CSS)
function getCanvasCoords(e) {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return {
        clickX: (e.clientX - rect.left) * scaleX,
        clickY: (e.clientY - rect.top) * scaleY
    };
}

// --- INTERACCIÓN DEL EDITOR ---

function applyGridSnap(x, y, e) {
    if (!gridSnapEnabled || (e && e.altKey)) return { x, y }; // Alt = libre, sin snap
    return snapToGrid(x, y);
}

canvas.addEventListener('mousedown', (e) => {
    if (!editorMode) return;
    const { clickX, clickY } = getCanvasCoords(e);

    if (currentTool === 'select') {
        // ¿Agarré un waypoint de alguna ruta?
        for (const pathObj of paths) {
            for (let i = 0; i < pathObj.points.length; i++) {
                const p = pathObj.points[i];
                if (Math.hypot(clickX - p.x, clickY - p.y) <= 8) {
                    dragTarget = { kind: 'waypoint', ref: pathObj.points, index: i };
                    return;
                }
            }
        }
        // ¿Agarré un spot?
        for (const s of spots) {
            if (Math.hypot(clickX - s.x, clickY - s.y) <= s.radius) {
                dragTarget = { kind: 'spot', ref: s };
                return;
            }
        }
    } else if (currentTool === 'path') {
        // El snap magnético a un punto existente tiene prioridad sobre el snap de grilla:
        // así una ruta nueva puede terminar EXACTO en la misma meta/punto que otra.
        const magnet = findMagnetPoint(clickX, clickY);
        const point = magnet || applyGridSnap(clickX, clickY, e);
        if (!drawingPath) {
            drawingPath = {
                id: 'ruta_' + Date.now(),
                name: 'Ruta ' + (paths.length + 1),
                color: `hsl(${Math.floor(Math.random() * 360)}, 80%, 60%)`,
                points: []
            };
            document.getElementById('btn-finish-path').classList.remove('hidden');
        }
        drawingPath.points.push(point);
    } else if (currentTool === 'spot') {
        const snapped = applyGridSnap(clickX, clickY, e);
        if (isSpotPositionValid(snapped.x, snapped.y)) {
            spots.push({ x: snapped.x, y: snapped.y, radius: SPOT_RADIUS, tower: null });
        }
    } else if (currentTool === 'delete') {
        // Borrar waypoint (si no deja la ruta con menos de 2 puntos)
        for (const pathObj of paths) {
            for (let i = 0; i < pathObj.points.length; i++) {
                const p = pathObj.points[i];
                if (Math.hypot(clickX - p.x, clickY - p.y) <= 8 && pathObj.points.length > 2) {
                    pathObj.points.splice(i, 1);
                    return;
                }
            }
        }
        // Borrar spot (solo si no tiene torre construida encima)
        for (let i = 0; i < spots.length; i++) {
            const s = spots[i];
            if (!s.tower && Math.hypot(clickX - s.x, clickY - s.y) <= s.radius) {
                spots.splice(i, 1);
                return;
            }
        }
    }
});

canvas.addEventListener('mousemove', (e) => {
    if (!editorMode) return;
    const { clickX, clickY } = getCanvasCoords(e);
    mouseCanvasPos = { x: clickX, y: clickY };

    // Feedback visual de snap magnético mientras se dibuja una ruta
    pathHoverMagnetPoint = (currentTool === 'path') ? findMagnetPoint(clickX, clickY) : null;

    if (!dragTarget) return;
    const snapped = applyGridSnap(clickX, clickY, e);

    if (dragTarget.kind === 'waypoint') {
        dragTarget.ref[dragTarget.index] = snapped;
    } else if (dragTarget.kind === 'spot') {
        // Solo se mueve si la nueva posición es válida (no pisa una ruta ni otro spot)
        if (isSpotPositionValid(snapped.x, snapped.y, dragTarget.ref)) {
            dragTarget.ref.x = snapped.x;
            dragTarget.ref.y = snapped.y;
        }
    }
});

canvas.addEventListener('mouseup', () => { dragTarget = null; });
canvas.addEventListener('mouseleave', () => { dragTarget = null; });

// Botones de herramienta
document.querySelectorAll('.tool-btn[id^="tool-"]').forEach(btn => {
    btn.addEventListener('click', () => {
        document.querySelectorAll('.tool-btn[id^="tool-"]').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        currentTool = btn.id.replace('tool-', '');
        // Si cambio de herramienta a mitad de dibujar una ruta, la descarto
        if (currentTool !== 'path') {
            drawingPath = null;
            document.getElementById('btn-finish-path').classList.add('hidden');
        }
        const hints = {
            select: 'Arrastrá un punto blanco (ruta) o un spot para moverlo.',
            path: 'Click para agregar puntos. Si te acercás a un punto de otra ruta, se resalta en amarillo y podés engancharte ahí (útil para compartir meta). Tocá "Terminar Ruta" al final.',
            spot: 'Click en una celda libre (fuera del halo rojo) para poner un spot de construcción.',
            delete: 'Click sobre un punto de ruta o un spot para borrarlo.'
        };
        document.getElementById('editor-hint').innerText = hints[currentTool] || '';
    });
});

document.getElementById('btn-finish-path').addEventListener('click', () => {
    if (drawingPath && drawingPath.points.length >= 2) {
        paths.push(drawingPath);
    }
    drawingPath = null;
    document.getElementById('btn-finish-path').classList.add('hidden');
    renderPathList();
});

document.getElementById('btn-grid-toggle').addEventListener('click', (e) => {
    gridSnapEnabled = !gridSnapEnabled;
    e.currentTarget.classList.toggle('active', gridSnapEnabled);
});

document.getElementById('btn-clear-level').addEventListener('click', () => {
    if (!confirm('¿Borrar todas las rutas y spots del nivel?')) return;
    paths = [];
    spots = [];
    drawingPath = null;
    document.getElementById('btn-finish-path').classList.add('hidden');
    renderPathList();
});

document.getElementById('btn-toggle-editor').addEventListener('click', (e) => {
    editorMode = !editorMode;
    document.getElementById('editor-toolbar').classList.toggle('hidden', !editorMode);
    e.currentTarget.innerText = editorMode ? '▶️ Jugar' : '🛠️ Editor';
    hideBuildMenu();
    selectedSpot = null;
    if (!editorMode) {
        document.getElementById('wave-editor-panel').classList.add('hidden');
        document.getElementById('enemy-editor-panel').classList.add('hidden');
        setEditorTab('geometry');
    }
});

function showBuildMenu(x, y) {
    const menu = document.getElementById('build-menu');
    menu.style.display = 'block';
    menu.style.left = x + 'px';
    menu.style.top = y + 'px';
    updateUI(); // refreshes button availability
}

function hideBuildMenu() {
    document.getElementById('build-menu').style.display = 'none';
}

// Build buttons logic
document.querySelectorAll('.build-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
        if (!selectedSpot) return;
        
        const typeKey = e.currentTarget.getAttribute('data-type');
        const cost = TOWER_TYPES[typeKey].cost;

        if (testModeUnlimitedGold || gold >= cost) {
            if (!testModeUnlimitedGold) gold -= cost;
            const newTower = new Tower(selectedSpot, typeKey);
            towers.push(newTower);
            selectedSpot.tower = newTower;
            
            spawnExplosion(selectedSpot.x, selectedSpot.y, 30, '#fff');
            
            hideBuildMenu();
            selectedSpot = null;
            updateUI();
        }
    });
});

document.getElementById('btn-next-wave').addEventListener('click', () => {
    if (!waveActive) {
        startWave();
    }
});

document.getElementById('btn-speed').addEventListener('click', (e) => {
    if (gameSpeed === 1) {
        gameSpeed = 2;
        e.currentTarget.classList.remove('bg-gray-700/80', 'hover:bg-gray-600');
        e.currentTarget.classList.add('bg-yellow-600/80', 'hover:bg-yellow-500');
    } else if (gameSpeed === 2) {
        gameSpeed = 3;
        e.currentTarget.classList.remove('bg-yellow-600/80', 'hover:bg-yellow-500');
        e.currentTarget.classList.add('bg-red-700/80', 'hover:bg-red-600');
    } else {
        gameSpeed = 1;
        e.currentTarget.classList.remove('bg-red-700/80', 'hover:bg-red-600');
        e.currentTarget.classList.add('bg-gray-700/80', 'hover:bg-gray-600');
    }
    e.currentTarget.innerText = gameSpeed + 'x';
});

document.getElementById('btn-start').addEventListener('click', () => {
    document.getElementById('start-screen').style.display = 'none';
    document.getElementById('btn-speed').classList.remove('hidden');
    isPlaying = true;
    lastTime = performance.now();
    gold = startingGold; // Aplica el oro inicial configurado en el editor
    document.getElementById('btn-next-wave').classList.remove('hidden'); // Espera al click manual, sin countdown
    updateUI();
});

// --- CONFIGURACIÓN GENERAL DEL NIVEL ---

document.getElementById('input-starting-gold').addEventListener('input', (e) => {
    startingGold = parseFloat(e.target.value) || 0;
});

document.getElementById('input-test-mode').addEventListener('change', (e) => {
    testModeUnlimitedGold = e.target.checked;
    updateUI();
});

document.getElementById('resist-level-1').addEventListener('input', (e) => {
    RESISTANCE_LEVELS[1] = (parseFloat(e.target.value) || 0) / 100;
});
document.getElementById('resist-level-2').addEventListener('input', (e) => {
    RESISTANCE_LEVELS[2] = (parseFloat(e.target.value) || 0) / 100;
});
document.getElementById('resist-level-3').addEventListener('input', (e) => {
    RESISTANCE_LEVELS[3] = (parseFloat(e.target.value) || 0) / 100;
});

// --- LISTA DE RUTAS: renombrar o borrar una ruta completa ---

function renderPathList() {
    const container = document.getElementById('path-list');
    if (!container) return;
    container.innerHTML = '<span class="text-gray-400">Rutas:</span>';

    paths.forEach(p => {
        const chip = document.createElement('div');
        chip.className = 'flex items-center gap-1 bg-black/30 rounded px-2 py-1';
        chip.innerHTML = `
            <span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${p.color};"></span>
            <input type="text" class="path-name-input text-black rounded px-1" data-path-id="${p.id}" value="${p.name}" style="width:80px;">
            <button class="tool-btn" style="background:#ef4444; color:#fff; padding:2px 6px;" data-action="delete-path" data-path-id="${p.id}">🗑️</button>
        `;
        container.appendChild(chip);
    });

    if (paths.length === 0) {
        container.innerHTML += '<span class="text-gray-500">(sin rutas todavía)</span>';
    }
}

document.getElementById('path-list').addEventListener('input', (e) => {
    if (!e.target.classList.contains('path-name-input')) return;
    const p = paths.find(pp => pp.id === e.target.dataset.pathId);
    if (p) p.name = e.target.value;
});

document.getElementById('path-list').addEventListener('click', (e) => {
    if (e.target.dataset.action !== 'delete-path') return;
    const pathId = e.target.dataset.pathId;
    if (!confirm('¿Borrar esta ruta completa? Los grupos de oleada que la usaban dejarán de generar enemigos.')) return;
    paths = paths.filter(p => p.id !== pathId);
    renderPathList();
});

// --- EDITOR: PESTAÑAS (Geometría / Oleadas / Enemigos) ---

function setEditorTab(tab) {
    document.querySelectorAll('.editor-tab-btn').forEach(b => b.classList.remove('active'));
    document.getElementById('editor-tab-' + tab).classList.add('active');

    document.getElementById('geometry-tools').classList.toggle('hidden', tab !== 'geometry');
    document.getElementById('editor-hint').classList.toggle('hidden', tab !== 'geometry');
    document.getElementById('path-list').classList.toggle('hidden', tab !== 'geometry');
    document.getElementById('wave-editor-panel').classList.toggle('hidden', tab !== 'waves');
    document.getElementById('enemy-editor-panel').classList.toggle('hidden', tab !== 'enemies');

    if (tab === 'geometry') renderPathList();
    if (tab === 'waves') renderWaveEditor();
    if (tab === 'enemies') renderEnemyEditor();
}

document.getElementById('editor-tab-geometry').addEventListener('click', () => setEditorTab('geometry'));
document.getElementById('editor-tab-waves').addEventListener('click', () => setEditorTab('waves'));
document.getElementById('editor-tab-enemies').addEventListener('click', () => setEditorTab('enemies'));

// --- EDITOR DE ENEMIGOS ---

// Dibuja un preview mini del enemigo (mismo estilo visual que el juego real: cuerpo + ojos + sombra si vuela)
function drawEnemyPreview(canvas, data) {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    const cx = w / 2, cy = h / 2;
    const r = Math.min(w, h) / 2 - 4;
    ctx.clearRect(0, 0, w, h);

    if (data.tags && data.tags.includes('flying')) {
        ctx.beginPath();
        ctx.ellipse(cx, cy + r * 0.9, r * 0.8, r * 0.3, 0, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(0,0,0,0.35)';
        ctx.fill();
    }

    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = data.color;
    ctx.fill();

    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(cx - r * 0.3, cy - r * 0.15, r * 0.18, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(cx + r * 0.3, cy - r * 0.15, r * 0.18, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#f00';
    ctx.beginPath(); ctx.arc(cx - r * 0.3, cy - r * 0.15, r * 0.08, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(cx + r * 0.3, cy - r * 0.15, r * 0.08, 0, Math.PI * 2); ctx.fill();
}

function renderEnemyEditor() {
    const container = document.getElementById('enemy-list');
    container.innerHTML = '';

    Object.keys(ENEMY_TYPES).forEach(id => {
        const e = ENEMY_TYPES[id];
        const card = document.createElement('div');
        card.className = 'enemy-card';
        card.innerHTML = `
            <div class="flex justify-between items-center gap-2 mb-2">
                <canvas class="enemy-preview" data-id="${id}" width="40" height="40" style="background:rgba(0,0,0,0.25); border-radius:50%;"></canvas>
                <input type="text" class="enemy-input flex-1" data-id="${id}" data-field="name" value="${e.name}">
                <button class="tool-btn" style="background:#ef4444; color:#fff; padding:2px 8px;" data-action="delete-enemy" data-id="${id}">🗑️</button>
            </div>
            <div class="grid grid-cols-2 gap-2 text-xs mb-2">
                <label>HP <input type="number" class="enemy-input" data-id="${id}" data-field="hp" value="${e.hp}"></label>
                <label>Velocidad <input type="number" class="enemy-input" data-id="${id}" data-field="speed" value="${e.speed}"></label>
                <label>Recompensa (oro) <input type="number" class="enemy-input" data-id="${id}" data-field="reward" value="${e.reward}"></label>
                <label>Radio (tamaño) <input type="number" class="enemy-input" data-id="${id}" data-field="radius" value="${e.radius}"></label>
                <label>Daño a soldados <input type="number" class="enemy-input" data-id="${id}" data-field="meleeDamage" value="${e.meleeDamage ?? 5}"></label>
                <label>Daño a la base <input type="number" class="enemy-input" data-id="${id}" data-field="baseDamage" value="${e.baseDamage ?? 1}"></label>
                <label>Resistencia
                    <select class="enemy-input" data-id="${id}" data-field="resistance">
                        <option value="0" ${(e.resistance || 0) === 0 ? 'selected' : ''}>Ninguna</option>
                        <option value="1" ${e.resistance === 1 ? 'selected' : ''}>Nivel 1</option>
                        <option value="2" ${e.resistance === 2 ? 'selected' : ''}>Nivel 2</option>
                        <option value="3" ${e.resistance === 3 ? 'selected' : ''}>Nivel 3</option>
                    </select>
                </label>
                <label>Color <input type="color" class="enemy-input" data-id="${id}" data-field="color" value="${e.color}"></label>
            </div>
            <div class="flex gap-3 text-xs">
                ${KNOWN_TAGS.map(tag => `
                    <label class="flex items-center gap-1">
                        <input type="checkbox" data-action="toggle-tag" data-id="${id}" data-tag="${tag}" ${e.tags.includes(tag) ? 'checked' : ''}>
                        ${TAG_LABELS[tag] || tag}
                    </label>
                `).join('')}
            </div>
        `;
        container.appendChild(card);
        drawEnemyPreview(card.querySelector('.enemy-preview'), e);
    });
}

// Edición de campos de texto/número/color (se aplica en vivo mientras se escribe)
function applyEnemyFieldChange(t) {
    if (!t.classList.contains('enemy-input')) return;
    const id = t.dataset.id;
    const field = t.dataset.field;
    if (field === 'name' || field === 'color') {
        ENEMY_TYPES[id][field] = t.value;
    } else {
        ENEMY_TYPES[id][field] = parseFloat(t.value) || 0;
    }
    if (field === 'color' || field === 'radius') {
        drawEnemyPreview(document.querySelector(`.enemy-preview[data-id="${id}"]`), ENEMY_TYPES[id]);
    }
}

document.getElementById('enemy-list').addEventListener('input', (e) => applyEnemyFieldChange(e.target));
// El <select> de Resistencia no siempre dispara 'input' en todos los navegadores, por eso también escuchamos 'change'
document.getElementById('enemy-list').addEventListener('change', (e) => applyEnemyFieldChange(e.target));

// Checkboxes de tags
document.getElementById('enemy-list').addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.action !== 'toggle-tag') return;
    const id = t.dataset.id;
    const tag = t.dataset.tag;
    const tags = ENEMY_TYPES[id].tags;
    if (t.checked) {
        if (!tags.includes(tag)) tags.push(tag);
    } else {
        ENEMY_TYPES[id].tags = tags.filter(x => x !== tag);
    }
    drawEnemyPreview(document.querySelector(`.enemy-preview[data-id="${id}"]`), ENEMY_TYPES[id]);
});

// Borrar un tipo de enemigo
document.getElementById('enemy-list').addEventListener('click', (e) => {
    const t = e.target;
    if (t.dataset.action !== 'delete-enemy') return;
    if (!confirm('¿Borrar este enemigo? Si está usado en alguna oleada, ese grupo dejará de generarse.')) return;
    delete ENEMY_TYPES[t.dataset.id];
    renderEnemyEditor();
});

document.getElementById('btn-add-enemy').addEventListener('click', () => {
    const id = 'enemigo_' + Date.now();
    ENEMY_TYPES[id] = { name: 'Nuevo Enemigo', hp: 20, speed: 60, reward: 1, radius: 10, color: '#9ca3af', tags: [], meleeDamage: 5, baseDamage: 1, resistance: 0 };
    renderEnemyEditor();
});

// --- EDITOR DE OLEADAS ---

function renderWaveEditor() {
    const container = document.getElementById('wave-list');
    container.innerHTML = '';

    WAVES.forEach((wave, wIdx) => {
        const waveDiv = document.createElement('div');
        waveDiv.className = 'wave-card';
        waveDiv.innerHTML = `
            <div class="flex justify-between items-center mb-2">
                <span class="font-display">Oleada ${wIdx + 1}</span>
                <div class="flex gap-1">
                    <button class="tool-btn" data-action="move-wave-up" data-wave="${wIdx}" ${wIdx === 0 ? 'disabled' : ''}>↑</button>
                    <button class="tool-btn" data-action="move-wave-down" data-wave="${wIdx}" ${wIdx === WAVES.length - 1 ? 'disabled' : ''}>↓</button>
                    <button class="tool-btn" style="background:#ef4444; color:#fff;" data-action="delete-wave" data-wave="${wIdx}">🗑️</button>
                </div>
            </div>
            <div class="flex flex-col gap-1">
                ${wave.groups.map((g, gIdx) => `
                    <div class="group-row flex gap-1 items-center text-xs flex-wrap">
                        <select data-action="group-field" data-wave="${wIdx}" data-group="${gIdx}" data-field="type">
                            ${Object.keys(ENEMY_TYPES).map(eid => `<option value="${eid}" ${g.type === eid ? 'selected' : ''}>${ENEMY_TYPES[eid].name}</option>`).join('')}
                        </select>
                        <select data-action="group-field" data-wave="${wIdx}" data-group="${gIdx}" data-field="pathId">
                            ${paths.map(p => `<option value="${p.id}" ${g.pathId === p.id ? 'selected' : ''}>${p.name}</option>`).join('')}
                        </select>
                        <span class="text-gray-400">Cant.</span>
                        <input type="number" title="Cantidad" class="w-12" data-action="group-field" data-wave="${wIdx}" data-group="${gIdx}" data-field="count" value="${g.count}">
                        <span class="text-gray-400">Interv.</span>
                        <input type="number" title="Intervalo (s)" step="0.1" class="w-14" data-action="group-field" data-wave="${wIdx}" data-group="${gIdx}" data-field="interval" value="${g.interval}">
                        <span class="text-gray-400">Delay</span>
                        <input type="number" title="Delay inicial (s)" step="0.1" class="w-14" data-action="group-field" data-wave="${wIdx}" data-group="${gIdx}" data-field="startDelay" value="${g.startDelay || 0}">
                        <button class="tool-btn" style="background:#ef4444; color:#fff;" data-action="delete-group" data-wave="${wIdx}" data-group="${gIdx}">✕</button>
                    </div>
                `).join('')}
            </div>
            <button class="tool-btn mt-2" data-action="add-group" data-wave="${wIdx}">+ Grupo</button>
        `;
        container.appendChild(waveDiv);
    });
}

function handleGroupFieldChange(t) {
    if (t.dataset.action !== 'group-field') return;
    const wIdx = parseInt(t.dataset.wave);
    const gIdx = parseInt(t.dataset.group);
    const field = t.dataset.field;
    const group = WAVES[wIdx].groups[gIdx];
    if (field === 'type' || field === 'pathId') {
        group[field] = t.value;
    } else {
        group[field] = parseFloat(t.value) || 0;
    }
}

document.getElementById('wave-list').addEventListener('input', (e) => handleGroupFieldChange(e.target));
document.getElementById('wave-list').addEventListener('change', (e) => handleGroupFieldChange(e.target));

document.getElementById('wave-list').addEventListener('click', (e) => {
    const t = e.target;
    const action = t.dataset.action;
    if (!action) return;
    const wIdx = parseInt(t.dataset.wave);

    if (action === 'add-group') {
        WAVES[wIdx].groups.push({
            pathId: paths[0] ? paths[0].id : '',
            type: Object.keys(ENEMY_TYPES)[0],
            count: 5, interval: 1.0, startDelay: 0
        });
        renderWaveEditor();
    } else if (action === 'delete-group') {
        WAVES[wIdx].groups.splice(parseInt(t.dataset.group), 1);
        renderWaveEditor();
    } else if (action === 'delete-wave') {
        WAVES.splice(wIdx, 1);
        renderWaveEditor();
    } else if (action === 'move-wave-up' && wIdx > 0) {
        [WAVES[wIdx - 1], WAVES[wIdx]] = [WAVES[wIdx], WAVES[wIdx - 1]];
        renderWaveEditor();
    } else if (action === 'move-wave-down' && wIdx < WAVES.length - 1) {
        [WAVES[wIdx + 1], WAVES[wIdx]] = [WAVES[wIdx], WAVES[wIdx + 1]];
        renderWaveEditor();
    }
});

document.getElementById('btn-add-wave').addEventListener('click', () => {
    WAVES.push({ groups: [] });
    renderWaveEditor();
});

// Poblar la lista de rutas desde el arranque (sin depender de que se cambie de pestaña primero)
renderPathList();

// Start loop
requestAnimationFrame(loop);
