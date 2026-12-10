"""History data needed by the run comparison (issue #166).

The comparison itself runs in the frontend from the existing
/api/network-history data — no new endpoint was needed. These
tests pin down the contract the comparison relies on: every
saved record carries its id, timestamp and all comparable
metrics, and missing measurements come back as null (never
zero), so the frontend can tell "unavailable" from a real zero.
"""

from test_network_test_validation import VALID_TEST, post_test


COMPARABLE_FIELDS = (
    "id",
    "timestamp",
    "download_mbps",
    "upload_mbps",
    "ping_ms",
    "jitter_ms",
    "packet_loss",
    "connectivity_score",
)


def test_two_saved_runs_expose_every_comparable_field(client):
    # Fixed timestamps: VALID_TEST stamps "now", so relying on it
    # would flip the chronological order once the run date passes
    # the second run's timestamp.
    first = {
        **VALID_TEST,
        "timestamp": "2026-12-08T10:00:00.000Z",
        "download_mbps": 50.0,
        "ping_ms": 20,
    }
    second = {
        **VALID_TEST,
        "timestamp": "2026-12-09T10:00:00.000Z",
        "download_mbps": 75.0,
        "ping_ms": 30,
    }

    assert post_test(client, first).status_code == 200
    assert post_test(client, second).status_code == 200

    response = client.get("/api/network-history", params={"range": "all"})

    assert response.status_code == 200
    records = response.json()
    assert len(records) == 2
    assert records[0]["id"] != records[1]["id"]
    assert records[0]["timestamp"] != records[1]["timestamp"]

    for record in records:
        for field in COMPARABLE_FIELDS:
            assert field in record, f"missing {field} in history record"

    assert records[0]["download_mbps"] == 50.0
    assert records[1]["download_mbps"] == 75.0
    assert records[0]["ping_ms"] == 20
    assert records[1]["ping_ms"] == 30


def test_missing_measurements_are_null_for_comparison(client):
    payload = {**VALID_TEST, "ping_ms": None, "jitter_ms": None}

    assert post_test(client, payload).status_code == 200

    response = client.get("/api/network-history", params={"range": "all"})

    assert response.status_code == 200
    record = response.json()[0]
    assert record["ping_ms"] is None
    assert record["jitter_ms"] is None
    # A real zero is kept, so it is never confused with missing.
    assert record["packet_loss"] == 0
