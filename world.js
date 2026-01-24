import { createNoise2D } from 'https://esm.sh/simplex-noise@4.0.1';

// Infinite chunk generation
const TILE_SIZE = 64; // Visual size of one tile
const CHUNK_SIZE = 16; // Tiles per chunk (16x16)
const CHUNK_PIXEL_SIZE = TILE_SIZE * CHUNK_SIZE;

let noise2D = null;
let worldSeed = 0;

export function initWorld(seed) {
    worldSeed = seed;
    noise2D = createNoise2D(() => {
        // Simple PRNG based on seed
        seed = (seed * 9301 + 49297) % 233280;
        return seed / 233280;
    });
}

const groundImage = new Image();
groundImage.src = 'ground_tile.png';

export function renderWorld(ctx, cameraX, cameraY, canvasWidth, canvasHeight) {
    if (!groundImage.complete) return;

    // Calculate visible chunks
    const startX = Math.floor(cameraX / TILE_SIZE) - 1;
    const endX = Math.floor((cameraX + canvasWidth) / TILE_SIZE) + 1;
    const startY = Math.floor(cameraY / TILE_SIZE) - 1;
    const endY = Math.floor((cameraY + canvasHeight) / TILE_SIZE) + 1;

    for (let y = startY; y <= endY; y++) {
        for (let x = startX; x <= endX; x++) {
            // World limits (50,000px radius approx 780 tiles)
            const dist = Math.sqrt(x*x + y*y) * TILE_SIZE;
            if (dist > 50000) {
                // Draw Void
                ctx.fillStyle = "#000";
                ctx.fillRect(x * TILE_SIZE - cameraX, y * TILE_SIZE - cameraY, TILE_SIZE, TILE_SIZE);
                continue;
            }

            // Procedural variation
            // We use noise to slightly tint the floor or choose variants
            // For this version, we just tile the image for performance and clean look
            // But we can add overlays based on noise
            
            ctx.drawImage(groundImage, x * TILE_SIZE - cameraX, y * TILE_SIZE - cameraY, TILE_SIZE, TILE_SIZE);

            // Add darkness overlay based on noise
            const n = noise2D(x * 0.1, y * 0.1);
            if (n > 0.5) {
                ctx.fillStyle = `rgba(0, 0, 0, ${n * 0.5})`;
                ctx.fillRect(x * TILE_SIZE - cameraX, y * TILE_SIZE - cameraY, TILE_SIZE, TILE_SIZE);
            }
        }
    }
    
    // Draw boundary indicator
    // (Optional visual cue handled by void check above)
}