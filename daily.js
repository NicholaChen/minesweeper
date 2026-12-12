/*
 * Daily map, built from the date instead of a pre-generated list.
 *
 * The date string seeds a small deterministic random generator, so every
 * player gets the same board on the same calendar day. The board is Expert
 * sized and is regenerated (with the same seed stream) until the solver can
 * clear it from the green start square without guessing.
 *
 * Changing DAILY_SEED_VERSION, the board size or the solver changes every
 * future daily map, so bump the version deliberately.
 */

const DAILY_WIDTH = 30;
const DAILY_HEIGHT = 16;
const DAILY_MINES = 99;
const DAILY_SEED_VERSION = 1;
const DAILY_MAX_ATTEMPTS = 4000;

// Calendar date in the player's own time zone, e.g. "2026-12-11".
function localDateKey(d = new Date()) {
    return d.getFullYear() + "-" +
        String(d.getMonth() + 1).padStart(2, "0") + "-" +
        String(d.getDate()).padStart(2, "0");
}

function formatDailyDate(key) {
    const [y, m, d] = key.split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: "numeric", month: "long" });
}

// 32-bit string hash (cyrb-style) used to seed the generator.
function hashString(s) {
    let h = 1779033703 ^ s.length;
    for (let i = 0; i < s.length; i++) {
        h = Math.imul(h ^ s.charCodeAt(i), 3432918353);
        h = (h << 13) | (h >>> 19);
    }
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return (h ^ (h >>> 16)) >>> 0;
}

// mulberry32: small, fast, and identical in every JavaScript engine.
function seededRandom(seed) {
    let a = seed >>> 0;
    return function () {
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function dailyBoardFromMines(mines, first) {
    const m = [];
    for (let y = 0; y < DAILY_HEIGHT; y++) {
        m[y] = [];
        for (let x = 0; x < DAILY_WIDTH; x++) m[y][x] = { value: 0, opened: false, flagged: false };
    }
    for (const id of mines) m[Math.floor(id / DAILY_WIDTH)][id % DAILY_WIDTH].value = -1;
    for (let y = 0; y < DAILY_HEIGHT; y++) {
        for (let x = 0; x < DAILY_WIDTH; x++) {
            if (m[y][x].value != -1) m[y][x].value = adjacentMines(m, x, y);
        }
    }
    m[first.y][first.x].first = true;
    return m;
}

// Returns {key, first: {x, y}, mines: [ids], solvable}. Uses the solver, which
// reads the global board size and mine count, so those are swapped in and
// restored around the search.
function buildDailyMap(key) {
    const rng = seededRandom(hashString("minesweeper-daily-v" + DAILY_SEED_VERSION + "-" + key));

    // Keep the start square away from the edges so it opens a real area.
    const first = {
        x: 2 + Math.floor(rng() * (DAILY_WIDTH - 4)),
        y: 2 + Math.floor(rng() * (DAILY_HEIGHT - 4)),
    };

    const candidates = [];
    for (let y = 0; y < DAILY_HEIGHT; y++) {
        for (let x = 0; x < DAILY_WIDTH; x++) {
            if (Math.abs(x - first.x) > 1 || Math.abs(y - first.y) > 1) candidates.push(y * DAILY_WIDTH + x);
        }
    }

    const saved = { size_x, size_y, numMines, inGame };
    size_x = DAILY_WIDTH;
    size_y = DAILY_HEIGHT;
    numMines = DAILY_MINES;
    inGame = false; // the solver opens squares; it must not trigger a game win or loss

    let mines = null;
    let solvable = false;
    try {
        for (let attempt = 0; attempt < DAILY_MAX_ATTEMPTS; attempt++) {
            // Partial Fisher-Yates shuffle: the first DAILY_MINES entries are the mines.
            const pool = candidates.slice();
            for (let i = 0; i < DAILY_MINES; i++) {
                const j = i + Math.floor(rng() * (pool.length - i));
                const t = pool[i]; pool[i] = pool[j]; pool[j] = t;
            }
            mines = pool.slice(0, DAILY_MINES).sort((a, b) => a - b);

            const m = dailyBoardFromMines(mines, first);
            exposeTile(m, first.x, first.y);
            if (solve(m)) {
                solvable = true;
                break;
            }
        }
    } finally {
        size_x = saved.size_x;
        size_y = saved.size_y;
        numMines = saved.numMines;
        inGame = saved.inGame;
    }

    return { key, first, mines, solvable, v: DAILY_SEED_VERSION };
}

// Today's map, from the local cache when it has already been built.
function getDailyMap(key = localDateKey()) {
    try {
        const cached = JSON.parse(localStorage.getItem("dailyMap"));
        if (cached && cached.key == key && cached.v == DAILY_SEED_VERSION && Array.isArray(cached.mines)) {
            return cached;
        }
    } catch (e) {
    }
    const built = buildDailyMap(key);
    try {
        localStorage.setItem("dailyMap", JSON.stringify(built));
    } catch (e) {
    }
    return built;
}
