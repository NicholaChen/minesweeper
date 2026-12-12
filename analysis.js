/*
 * Mine probability analysis.
 *
 * analyze(map, analysisMap, simple, max) returns a fresh grid of {probability}
 * where probability is 0 (certainly safe), 1 (certainly a mine), a value in
 * between, or null (simple mode: not certain either way).
 *
 * How it works
 * 1. Every opened number is a constraint on its unopened neighbours. Trivial
 *    constraints (all of them mines / none of them mines) are applied until
 *    nothing changes.
 * 2. The remaining unknown squares next to a number are split into regions:
 *    squares that share a constraint, directly or through other squares.
 *    Regions are independent of each other apart from the total mine count.
 * 3. Each region is enumerated on its own (depth-first, pruned by the
 *    constraints). Instead of keeping every configuration, we only record
 *      count[k]        number of valid configurations using k mines
 *      cellCount[s][k] how many of those have a mine on square s
 * 4. Regions are combined by convolving their count[] arrays, so the work is
 *    roughly sum of regions rather than the product of them. A combined total
 *    of t frontier mines leaves (minesLeft - t) mines for the U squares that
 *    touch no number, which can happen in C(U, minesLeft - t) ways. That
 *    binomial is the weight for t. Weights are handled in log space because
 *    they overflow doubles on large boards.
 */

var analysisDebug = false;

var _logFactorials = [0];
function logFactorial(n) {
    for (let i = _logFactorials.length; i <= n; i++) {
        _logFactorials[i] = _logFactorials[i - 1] + Math.log(i);
    }
    return _logFactorials[n];
}
function logChoose(n, k) {
    if (k < 0 || k > n) return -Infinity;
    return logFactorial(n) - logFactorial(k) - logFactorial(n - k);
}

function convolve(a, b) {
    const out = new Array(a.length + b.length - 1).fill(0);
    for (let i = 0; i < a.length; i++) {
        if (a[i] == 0) continue;
        for (let j = 0; j < b.length; j++) {
            out[i + j] += a[i] * b[j];
        }
    }
    return out;
}

// Scales an array so its largest entry is 1. Probabilities are ratios, so a
// region's counts can be rescaled freely as long as its cell counts are too.
function normalizeScale(arr) {
    let m = 0;
    for (let i = 0; i < arr.length; i++) if (arr[i] > m) m = arr[i];
    return m > 0 ? m : 1;
}

function analyze(map_, a, simple = false, max) {
    if (analysisDebug) console.time("analyze");

    const H = map_.length;
    const W = H ? map_[0].length : 0;
    const N = W * H;

    const isOpen = new Uint8Array(N);
    const value = new Int16Array(N);
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            isOpen[y * W + x] = map_[y][x].opened ? 1 : 0;
            value[y * W + x] = map_[y][x].value;
        }
    }

    const neighbours = (i) => {
        const x = i % W, y = (i / W) | 0, out = [];
        for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
                if (dx == 0 && dy == 0) continue;
                const nx = x + dx, ny = y + dy;
                if (nx >= 0 && nx < W && ny >= 0 && ny < H) out.push(ny * W + nx);
            }
        }
        return out;
    };

    // P[i]: 0 safe, 1 mine, null unknown.
    const P = new Array(N).fill(null);
    for (let i = 0; i < N; i++) {
        if (isOpen[i]) P[i] = value[i] == -1 ? 1 : 0; // an opened mine (infinite lives) is a known mine
    }

    // Constraints from opened numbers.
    const constraints = [];
    for (let i = 0; i < N; i++) {
        if (!isOpen[i] || value[i] < 0) continue;
        let need = value[i];
        const cells = [];
        for (const n of neighbours(i)) {
            if (isOpen[n]) {
                if (value[n] == -1) need -= 1;
            } else {
                cells.push(n);
            }
        }
        if (cells.length > 0) constraints.push({ cells, need });
    }

    // 1. Trivial deductions until nothing changes.
    let changed = true;
    while (changed) {
        changed = false;
        for (const c of constraints) {
            let mines = 0;
            const unknown = [];
            for (const s of c.cells) {
                if (P[s] === 1) mines++;
                else if (P[s] === null) unknown.push(s);
            }
            if (unknown.length == 0) continue;
            const remaining = c.need - mines;
            if (remaining == unknown.length) {
                for (const s of unknown) P[s] = 1;
                changed = true;
            } else if (remaining == 0) {
                for (const s of unknown) P[s] = 0;
                changed = true;
            }
        }
    }

    // Mines known before region enumeration (used by the weighting step).
    let knownMines = 0;
    for (let i = 0; i < N; i++) if (P[i] === 1) knownMines++;

    // 2. Reduced constraints over still-unknown squares, grouped into regions.
    const reduced = [];
    for (const c of constraints) {
        let mines = 0;
        const unknown = [];
        for (const s of c.cells) {
            if (P[s] === 1) mines++;
            else if (P[s] === null) unknown.push(s);
        }
        if (unknown.length > 0) reduced.push({ cells: unknown, need: c.need - mines });
    }

    const consOfCell = new Map(); // square -> indices into reduced
    reduced.forEach((c, ci) => {
        for (const s of c.cells) {
            if (!consOfCell.has(s)) consOfCell.set(s, []);
            consOfCell.get(s).push(ci);
        }
    });

    const regionOf = new Map();
    const regions = [];
    for (const start of consOfCell.keys()) {
        if (regionOf.has(start)) continue;
        // Breadth-first order keeps related squares adjacent, which makes the
        // constraint pruning below kick in early.
        const order = [start];
        regionOf.set(start, regions.length);
        for (let q = 0; q < order.length; q++) {
            for (const ci of consOfCell.get(order[q])) {
                for (const s of reduced[ci].cells) {
                    if (!regionOf.has(s)) {
                        regionOf.set(s, regions.length);
                        order.push(s);
                    }
                }
            }
        }
        regions.push(order);
    }

    // 3. Enumerate each region.
    let leavesTotal = 0;
    let aborted = false;
    const results = [];

    for (const cells of regions) {
        const n = cells.length;
        const local = new Map();
        cells.forEach((s, i) => local.set(s, i));

        const consIds = new Set();
        for (const s of cells) for (const ci of consOfCell.get(s)) consIds.add(ci);
        const consList = [...consIds];
        const need = consList.map((ci) => reduced[ci].need);
        const left = consList.map((ci) => reduced[ci].cells.length);
        const consIndex = new Map(consList.map((ci, i) => [ci, i]));
        const cellCons = cells.map((s) => consOfCell.get(s).map((ci) => consIndex.get(ci)));

        const count = new Array(n + 1).fill(0);
        const cellCount = cells.map(() => new Array(n + 1).fill(0));
        const mineStack = [];

        const dfs = (pos) => {
            if (aborted) return;
            if (pos == n) {
                const k = mineStack.length;
                count[k] += 1;
                for (const s of mineStack) cellCount[s][k] += 1;
                leavesTotal++;
                if (max != null && leavesTotal > max) aborted = true;
                return;
            }
            const cs = cellCons[pos];

            // Square pos is safe.
            let ok = true;
            for (const c of cs) {
                left[c]--;
                if (need[c] > left[c]) ok = false;
            }
            if (ok) dfs(pos + 1);
            for (const c of cs) left[c]++;

            // Square pos is a mine.
            ok = true;
            for (const c of cs) {
                left[c]--;
                need[c]--;
                if (need[c] < 0) ok = false;
            }
            if (ok) {
                mineStack.push(pos);
                dfs(pos + 1);
                mineStack.pop();
            }
            for (const c of cs) {
                left[c]++;
                need[c]++;
            }
        };
        dfs(0);
        if (aborted) {
            if (analysisDebug) console.timeEnd("analyze");
            return null;
        }

        let total = 0;
        for (const v of count) total += v;
        const cellTotal = cellCount.map((cc) => cc.reduce((acc, v) => acc + v, 0));

        results.push({ cells, count, cellCount, total, cellTotal });
    }

    // Squares that are safe or mines in every configuration of their region.
    const certainP = P.slice();
    for (const r of results) {
        if (r.total == 0) continue; // contradictory region (hand-made map); leave it alone
        r.cells.forEach((s, i) => {
            if (r.cellTotal[i] == 0) certainP[s] = 0;
            else if (r.cellTotal[i] == r.total) certainP[s] = 1;
        });
    }

    const toGrid = (values) => {
        const out = [];
        for (let y = 0; y < H; y++) {
            out[y] = [];
            for (let x = 0; x < W; x++) out[y][x] = { probability: values[y * W + x] };
        }
        return out;
    };

    if (simple) {
        // Global count: if every mine is found, everything else is safe, and
        // if every safe square is found, everything else is a mine.
        let mines = 0, safe = 0;
        for (let i = 0; i < N; i++) {
            if (certainP[i] === 1) mines++;
            else if (certainP[i] === 0) safe++;
        }
        if (mines == numMines) {
            for (let i = 0; i < N; i++) if (certainP[i] === null) certainP[i] = 0;
        } else if (safe == N - numMines) {
            for (let i = 0; i < N; i++) if (certainP[i] === null) certainP[i] = 1;
        }
        if (analysisDebug) console.timeEnd("analyze");
        return toGrid(certainP);
    }

    // 4. Weight by the total number of mines.
    const outside = [];
    for (let i = 0; i < N; i++) if (P[i] === null && !regionOf.has(i)) outside.push(i);
    const U = outside.length;
    const minesLeft = numMines - knownMines;

    const live = results.filter((r) => r.total > 0);
    const dists = live.map((r) => {
        const scale = normalizeScale(r.count);
        r.scaledCount = r.count.map((v) => v / scale);
        r.scaledCellCount = r.cellCount.map((cc) => cc.map((v) => v / scale));
        return r.scaledCount;
    });

    // prefix[i] = convolution of regions before i, suffix[i] = regions from i on.
    const prefix = [[1]];
    for (let i = 0; i < dists.length; i++) prefix.push(convolve(prefix[i], dists[i]));
    const suffix = new Array(dists.length + 1);
    suffix[dists.length] = [1];
    for (let i = dists.length - 1; i >= 0; i--) suffix[i] = convolve(dists[i], suffix[i + 1]);
    const all = prefix[dists.length];

    // Relative weight of t frontier mines, normalized so the largest is 1.
    const logW = all.map((_, t) => logChoose(U, minesLeft - t));
    const maxLog = Math.max(...logW);
    const weight = logW.map((l) => (isFinite(l) ? Math.exp(l - maxLog) : 0));

    let T = 0;
    for (let t = 0; t < all.length; t++) T += all[t] * weight[t];

    const result = certainP.slice();
    const snap = (p) => (p < 1e-9 ? 0 : p > 1 - 1e-9 ? 1 : p);

    if (!(T > 0) || !isFinite(T)) {
        // The numbers and the mine count disagree (possible on hand-made maps).
        // Fall back to each region on its own and spread the rest evenly.
        let expectedFrontier = 0;
        for (const r of live) {
            r.cells.forEach((s, i) => {
                const p = r.cellTotal[i] / r.total;
                result[s] = snap(p);
                expectedFrontier += p;
            });
        }
        const p = U > 0 ? Math.min(1, Math.max(0, (minesLeft - expectedFrontier) / U)) : 0;
        for (const s of outside) result[s] = snap(p);
    } else {
        live.forEach((r, ri) => {
            const others = convolve(prefix[ri], suffix[ri + 1]);
            // regionWeight[k]: weight of this region holding k mines, summed over the others.
            const regionWeight = new Array(r.scaledCount.length).fill(0);
            for (let k = 0; k < regionWeight.length; k++) {
                let s = 0;
                for (let j = 0; j < others.length; j++) {
                    if (k + j < weight.length) s += others[j] * weight[k + j];
                }
                regionWeight[k] = s;
            }
            r.cells.forEach((s, i) => {
                if (result[s] === 0 || result[s] === 1) return; // certain already
                let num = 0;
                const cc = r.scaledCellCount[i];
                for (let k = 0; k < cc.length; k++) num += cc[k] * regionWeight[k];
                result[s] = snap(num / T);
            });
        });

        if (U > 0) {
            let expectedOutside = 0;
            for (let t = 0; t < all.length; t++) expectedOutside += all[t] * weight[t] * (minesLeft - t);
            const p = snap(Math.min(1, Math.max(0, expectedOutside / T / U)));
            for (const s of outside) result[s] = p;
        }
    }

    // Any square still unset (no information at all) gets the plain average.
    for (let i = 0; i < N; i++) {
        if (result[i] === null) result[i] = U > 0 ? snap(Math.max(0, minesLeft) / U) : 0;
    }

    if (analysisDebug) console.timeEnd("analyze");
    return toGrid(result);
}
