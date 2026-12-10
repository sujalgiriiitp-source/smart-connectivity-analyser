/**
 * Tests for comparing two saved diagnostic runs (Issue #166).
 *
 * The comparison uses the stored values and timestamps from the
 * existing /api/network-history data — no new API endpoint was
 * needed. The rules, matching the rest of the history UI:
 * 1. Missing measurements stay unavailable (null), never zero.
 * 2. Percentage change is omitted when either value is
 *    unavailable or the previous value is zero.
 * 3. A real zero as the current value is a genuine measurement
 *    and is compared normally.
 * 4. Improvement/worsening is judged per metric: higher is
 *    better for download, upload and score; lower is better
 *    for ping, jitter and packet loss.
 *
 * The pure comparison is tested directly; the DOM behaviour is
 * tested by driving the real loadNetworkHistory() and
 * setupButtons() against a stubbed DOM and a stubbed fetch,
 * following the pattern of tests/history-empty-states.test.js.
 */

const test = require("node:test");
const assert = require("node:assert/strict");

const {
    compareHistorySessions,
    loadNetworkHistory,
    renderHistoryComparison,
    setupButtons
} = require("../js/script.js");

/* ─── Minimal DOM stub ──────────────────────────────────── */

function createElement(tagName = "div") {
    const classes = new Set();
    const attributes = {};
    const listeners = {};
    const children = [];

    const element = {
        tagName: tagName.toUpperCase(),
        textContent: "",
        value: "",
        hidden: false,
        checked: false,
        disabled: false,
        indeterminate: false,
        type: "",
        className: "",
        dataset: {},
        style: {},
        children,
        clicked: false,
        classList: {
            add: (...names) => {
                names.forEach((name) => classes.add(name));
            },
            remove: (...names) => {
                names.forEach((name) => classes.delete(name));
            },
            toggle: (name, force) => {
                if (force === undefined) {
                    if (classes.has(name)) classes.delete(name);
                    else classes.add(name);
                } else if (force) {
                    classes.add(name);
                } else {
                    classes.delete(name);
                }
            },
            contains: (name) => classes.has(name)
        },
        setAttribute: (name, value) => {
            attributes[name] = String(value);
        },
        getAttribute: (name) => {
            return Object.prototype.hasOwnProperty.call(attributes, name)
                ? attributes[name]
                : null;
        },
        removeAttribute: (name) => {
            delete attributes[name];
        },
        addEventListener: (type, handler) => {
            if (!listeners[type]) listeners[type] = [];
            listeners[type].push(handler);
        },
        fire: (type, event = {}) => {
            (listeners[type] || []).forEach((handler) => handler(event));
        },
        appendChild: (child) => {
            children.push(child);
            // A native single-select auto-selects the first option
            // as soon as it is added, so a fresh select reports a
            // value even though no choice was made. Mirror that
            // here so the defaults logic is tested against real
            // browser behaviour instead of an empty value.
            if (
                element.value === "" &&
                child &&
                typeof child.value === "string" &&
                child.value !== ""
) {
                element.value = child.value;
            }
            return child;
        },
        append: (...nodes) => {
            nodes.forEach((node) => children.push(node));
        },
        replaceChildren: (...nodes) => {
            children.length = 0;
            // Removing every option clears the selection, as in a
            // real single-select: the value is empty until an
            // option is added.
            element.value = "";
            nodes.forEach((node) => element.appendChild(node));
        },
        click: () => {
            element.clicked = true;
        }
    };

    return element;
}

function createDocument() {
    const byId = new Map();

    return {
        register(id) {
            const element = createElement();
            byId.set(id, element);
            return element;
        },
        getElementById(id) {
            return byId.get(id) || null;
        },
        createElement(tagName) {
            return createElement(tagName);
        }
    };
}

const HISTORY_ELEMENT_IDS = [
    "history",
    "historyRange",
    "historyStartDate",
    "historyEndDate",
    "historyMinScore",
    "historyMaxScore",
    "historyMetric",
    "historyFilterMessage",
    "historyLoadingState",
    "historyEmptyState",
    "historyEmptyStateText",
    "historyEmptyRunTest",
    "historyEmptyClearFilters",
    "historyErrorState",
    "historyErrorRetry",
    "historyChartContainer",
    "historyRecordsList",
    "selectedHistoryCount",
    "deleteSelectedHistory",
    "selectAllHistoryRecords",
    "averageSpeed",
    "averagePing",
    "peakSpeed",
    "downtime",
    "startTest",
    "historyComparePrevious",
    "historyCompareCurrent",
    "historyCompareButton",
    "historyCompareMessage",
    "historyCompareResults"
];

function installDom() {
    const doc = createDocument();
    HISTORY_ELEMENT_IDS.forEach((id) => doc.register(id));
    doc.getElementById("historyRange").value = "recent";
    doc.getElementById("historyMetric").value = "all";
    doc.getElementById("historyLoadingState").hidden = true;
    doc.getElementById("historyEmptyState").hidden = true;
    doc.getElementById("historyErrorState").hidden = true;
    doc.getElementById("historyEmptyClearFilters").hidden = true;
    doc.getElementById("historyCompareResults").hidden = true;
    global.document = doc;
    return doc;
}

function allText(element) {
    if (!element) return "";
    let text = element.textContent || "";
    (element.children || []).forEach((child) => {
        text += " " + allText(child);
    });
    return text.replace(/\s+/g, " ").trim();
}

const firstRun = {
    id: 1,
    timestamp: "2026-12-08T10:00:00.000Z",
    download_mbps: 50,
    upload_mbps: 10,
    ping_ms: 20,
    jitter_ms: 4,
    packet_loss: 2,
    connectivity_score: 80,
    network_type: "Wi-Fi"
};

const secondRun = {
    id: 2,
    timestamp: "2026-12-09T10:00:00.000Z",
    download_mbps: 75,
    upload_mbps: 10,
    ping_ms: 30,
    jitter_ms: 4,
    packet_loss: 0,
    connectivity_score: 88,
    network_type: "Wi-Fi"
};

const thirdRun = {
    id: 3,
    timestamp: "2026-12-10T10:00:00.000Z",
    download_mbps: 90,
    upload_mbps: 12,
    ping_ms: 18,
    jitter_ms: 3,
    packet_loss: 0,
    connectivity_score: 92,
    network_type: "Wi-Fi"
};

function rowFor(comparison, key) {
    return comparison.rows.find((row) => row.key === key);
}

/* ─── Pure comparison ───────────────────────────────────── */

test("compareHistorySessions: improvement and worsening are judged per metric", () => {
    const comparison = compareHistorySessions(firstRun, secondRun);

    // Download rose 50 -> 75: higher is better, so improved.
    const download = rowFor(comparison, "download_mbps");
    assert.equal(download.previous, 50);
    assert.equal(download.current, 75);
    assert.equal(download.absoluteChange, 25);
    assert.equal(download.percentChange, 50);
    assert.equal(download.verdict, "improved");

    // Upload unchanged.
    const upload = rowFor(comparison, "upload_mbps");
    assert.equal(upload.absoluteChange, 0);
    assert.equal(upload.percentChange, 0);
    assert.equal(upload.verdict, "unchanged");

    // Ping rose 20 -> 30: lower is better, so worsened.
    const ping = rowFor(comparison, "ping");
    assert.equal(ping.absoluteChange, 10);
    assert.equal(ping.percentChange, 50);
    assert.equal(ping.verdict, "worsened");

    // Packet loss fell 2 -> 0: a real zero, improved by 100%.
    const loss = rowFor(comparison, "packet_loss");
    assert.equal(loss.current, 0);
    assert.equal(loss.absoluteChange, -2);
    assert.equal(loss.percentChange, -100);
    assert.equal(loss.verdict, "improved");

    // Score rose: improved.
    assert.equal(rowFor(comparison, "connectivity_score").verdict, "improved");
});

test("compareHistorySessions: missing measurements stay unavailable, never zero", () => {
    const comparison = compareHistorySessions(
        { ...firstRun, ping_ms: null, jitter_ms: null },
        { ...secondRun, ping_ms: 30 }
    );

    const ping = rowFor(comparison, "ping");
    assert.equal(ping.previous, null);
    assert.equal(ping.current, 30);
    assert.equal(ping.absoluteChange, null);
    assert.equal(ping.percentChange, null);
    assert.equal(ping.verdict, "unavailable");

    // A metric present in both runs is still compared.
    assert.equal(rowFor(comparison, "download_mbps").verdict, "improved");
});

test("compareHistorySessions: zero baseline omits the percentage, keeps the absolute change", () => {
    const comparison = compareHistorySessions(
        { ...firstRun, packet_loss: 0 },
        { ...secondRun, packet_loss: 1 }
    );

    const loss = rowFor(comparison, "packet_loss");
    assert.equal(loss.previous, 0);
    assert.equal(loss.absoluteChange, 1);
    assert.equal(loss.percentChange, null);
    assert.equal(loss.verdict, "worsened");
});

test("compareHistorySessions: both zero is unchanged, not a percentage", () => {
    const comparison = compareHistorySessions(
        { ...firstRun, packet_loss: 0 },
        { ...secondRun, packet_loss: 0 }
    );

    const loss = rowFor(comparison, "packet_loss");
    assert.equal(loss.absoluteChange, 0);
    assert.equal(loss.percentChange, null);
    assert.equal(loss.verdict, "unchanged");
});

test("compareHistorySessions: comparisons use stored values and timestamps", () => {
    const comparison = compareHistorySessions(firstRun, secondRun);

    assert.equal(comparison.previous.timestamp, firstRun.timestamp);
    assert.equal(comparison.current.timestamp, secondRun.timestamp);
    assert.equal(comparison.rows.length, 6);
});

/* ─── DOM wiring ────────────────────────────────────────── */

test("loading two runs enables compare and defaults to the two most recent", async () => {
    const doc = installDom();
    const originalFetch = global.fetch;
    global.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => [firstRun, secondRun]
    });

    try {
        await loadNetworkHistory();

        const previous = doc.getElementById("historyComparePrevious");
        const current = doc.getElementById("historyCompareCurrent");

        assert.equal(previous.children.length, 2);
        assert.equal(current.children.length, 2);
        assert.equal(previous.value, "1");
        assert.equal(current.value, "2");
        assert.equal(previous.disabled, false);
        assert.equal(current.disabled, false);
        assert.equal(doc.getElementById("historyCompareButton").disabled, false);
        assert.equal(doc.getElementById("historyCompareMessage").textContent, "");
    } finally {
        global.fetch = originalFetch;
        delete global.document;
    }
});

test("with three runs the current selector defaults to the newest run", async () => {
    const doc = installDom();
    const originalFetch = global.fetch;
    global.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => [firstRun, secondRun, thirdRun]
    });
                                try {
        await loadNetworkHistory();
        // A native select auto-selects the first (oldest) option on
        // load; the defaults must still be the two most recent.
                                    assert.equal(doc.getElementById("historyComparePrevious").value, "2");
                                    assert.equal(doc.getElementById("historyCompareCurrent").value, "3");
                                } finally {
                                    global.fetch = originalFetch;
                                    delete global.document;
                                }
                                });

test("reloading keeps selections that still exist", async () => {
    const doc = installDom();
    const originalFetch = global.fetch;
    global.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => [firstRun, secondRun, thirdRun]
    });
                                try {
        await loadNetworkHistory();
    
        doc.getElementById("historyComparePrevious").value = "1";
    doc.getElementById("historyCompareCurrent").value = "3";
    
            await loadNetworkHistory();

                                    assert.equal(doc.getElementById("historyComparePrevious").value, "1");
                                    assert.equal(doc.getElementById("historyCompareCurrent").value, "3");
                                } finally {
                                    global.fetch = originalFetch;
                                    delete global.document;
                                }
                                });

test("a selection that no longer exists falls back to the two most recent", async () => {
    const doc = installDom();
    const originalFetch = global.fetch;
    let runs = [firstRun, secondRun, thirdRun];
    global.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => runs
    });

    try {
        await loadNetworkHistory();

        doc.getElementById("historyComparePrevious").value = "1";
        doc.getElementById("historyCompareCurrent").value = "3";

        runs = [secondRun, thirdRun];
        await loadNetworkHistory();

        assert.equal(doc.getElementById("historyComparePrevious").value, "2");
        assert.equal(doc.getElementById("historyCompareCurrent").value, "3");
    } finally {
        global.fetch = originalFetch;
        delete global.document;
    }
});

test("both selectors on the same session reset to the two most recent", async () => {
    const doc = installDom();
    const originalFetch = global.fetch;
    global.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => [firstRun, secondRun, thirdRun]
    });

    try {
        await loadNetworkHistory();

        doc.getElementById("historyComparePrevious").value = "3";
        doc.getElementById("historyCompareCurrent").value = "3";

        await loadNetworkHistory();

        assert.equal(doc.getElementById("historyComparePrevious").value, "2");
        assert.equal(doc.getElementById("historyCompareCurrent").value, "3");
    } finally {
        global.fetch = originalFetch;
        delete global.document;
    }
});

test("fewer than two runs keeps compare disabled with a helpful message", async () => {
    const doc = installDom();
    const originalFetch = global.fetch;
    global.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => [firstRun]
    });

    try {
        await loadNetworkHistory();

        assert.equal(doc.getElementById("historyCompareButton").disabled, true);
        assert.match(
            doc.getElementById("historyCompareMessage").textContent,
            /at least two network tests/
        );
        assert.equal(doc.getElementById("historyCompareResults").hidden, true);
    } finally {
        global.fetch = originalFetch;
        delete global.document;
    }
});

test("compare button renders a table with values, changes and verdicts", async () => {
    const doc = installDom();
    const originalFetch = global.fetch;
    global.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => [firstRun, secondRun]
    });

    try {
        await loadNetworkHistory();
        setupButtons();
        doc.getElementById("historyCompareButton").fire("click");

        const results = doc.getElementById("historyCompareResults");
        assert.equal(results.hidden, false);

        const text = allText(results);
        assert.match(text, /Download/);
        assert.match(text, /50\.0 Mbps/);
        assert.match(text, /75\.0 Mbps/);
        assert.match(text, /\+25\.0 Mbps/);
        assert.match(text, /\+50\.0%/);
        assert.match(text, /Improved/);
        assert.match(text, /Worsened/);
        assert.match(text, /No change/);
        assert.equal(doc.getElementById("historyCompareMessage").textContent, "");
    } finally {
        global.fetch = originalFetch;
        delete global.document;
    }
});

test("comparing a session with itself shows a message and no table", async () => {
    const doc = installDom();
    const originalFetch = global.fetch;
    global.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => [firstRun, secondRun]
    });

    try {
        await loadNetworkHistory();

        doc.getElementById("historyComparePrevious").value = "2";
        doc.getElementById("historyCompareCurrent").value = "2";

        const comparison = renderHistoryComparison();

        assert.equal(comparison, null);
        assert.match(
            doc.getElementById("historyCompareMessage").textContent,
            /two different sessions/
        );
        assert.equal(doc.getElementById("historyCompareResults").hidden, true);
    } finally {
        global.fetch = originalFetch;
        delete global.document;
    }
});

test("unavailable values render as a dash, never as zero", async () => {
    const doc = installDom();
    const originalFetch = global.fetch;
    global.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => [
            { ...firstRun, ping_ms: null },
            secondRun
        ]
    });

    try {
        await loadNetworkHistory();
        renderHistoryComparison();

        const text = allText(doc.getElementById("historyCompareResults"));
        assert.match(text, /Ping/);
        assert.match(text, /—/);
        assert.match(text, /Unavailable/);
    } finally {
        global.fetch = originalFetch;
        delete global.document;
    }
});
