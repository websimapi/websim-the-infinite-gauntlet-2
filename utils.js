export function lerp(start, end, amt) {
    return (1 - amt) * start + amt * end;
}

export function clamp(val, min, max) {
    return Math.min(Math.max(val, min), max);
}

export function getDistance(x1, y1, x2, y2) {
    return Math.sqrt(Math.pow(x2 - x1, 2) + Math.pow(y2 - y1, 2));
}

export function generateUUID() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
        var r = Math.random() * 16 | 0, v = c == 'x' ? r : (r & 0x3 | 0x8);
        return v.toString(16);
    });
}

// Simple seeded random for consistent world gen if needed
export class PseudoRandom {
    constructor(seed) {
        this.seed = seed;
    }
    
    random() {
        var x = Math.sin(this.seed++) * 10000;
        return x - Math.floor(x);
    }
}