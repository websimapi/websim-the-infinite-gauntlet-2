// Handles WebSim Networking
const room = new WebsimSocket();

export const gameState = {
    peers: {},
    enemies: {}, // Keyed by ID
    projectiles: [],
    events: [],
    wave: 1,
    phase: 'active', // 'active' | 'rest'
    waveStart: Date.now(),
    seed: Math.random() * 10000,
    startTime: Date.now(),
    myId: null
};

export async function initNetwork(onStateUpdate, onEvent) {
    await room.initialize();
    gameState.myId = room.clientId;

    // Set initial presence
    room.updatePresence({
        x: 0,
        y: 0,
        hp: 100,
        maxHp: 100,
        dead: false,
        angle: 0,
        shopOpen: false,
        name: room.peers[room.clientId].username
    });

    // Subscribe to presence
    room.subscribePresence((presence) => {
        gameState.peers = presence;
    });

    // Subscribe to shared room state (enemies, wave info)
    room.subscribeRoomState((state) => {
        if (state.wave) gameState.wave = state.wave;
        if (state.phase) gameState.phase = state.phase;
        if (state.waveStart) gameState.waveStart = state.waveStart;
        if (state.seed) gameState.seed = state.seed;
        // Merge enemies logic - simpler to just overwrite for this scale
        if (state.enemies) {
            gameState.enemies = state.enemies;
        }
        if (state.startTime) gameState.startTime = state.startTime;
        
        onStateUpdate();
    });

    room.onmessage = (event) => {
        const data = event.data;
        onEvent(data);
    };

    // If I am the first/only peer, initialize the room state
    const peerIds = Object.keys(room.peers);
    if (peerIds.length === 1 || !room.roomState.startTime) {
        resetGameWorld();
    }
}

export function resetGameWorld() {
    room.updateRoomState({
        wave: 1,
        phase: 'active',
        waveStart: Date.now(),
        seed: Math.random() * 10000,
        startTime: Date.now(),
        enemies: {}
    });
}

export function updateMyPresence(data) {
    room.updatePresence(data);
}

export function broadcastEvent(type, payload) {
    room.send({
        type,
        clientId: gameState.myId,
        ...payload
    });
}

// Host functions (The client with lowest ID acts as host for AI)
export function isHost() {
    const ids = Object.keys(gameState.peers).sort();
    return ids[0] === gameState.myId;
}

export function updateWorldState(enemies, wave) {
    room.updateRoomState({
        enemies,
        wave
    });
}

export function setRoomState(data) {
    room.updateRoomState(data);
}