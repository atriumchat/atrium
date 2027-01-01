import sqlite3

def test_health_checks_keep_liveness_independent(client, monkeypatch):
    import app
    for endpoint in ("live", "ready"):
        r = client.get("/api/health/" + endpoint)
        assert r.status_code == 200 and r.json() == {"ok": True}
        assert r.headers["cache-control"] == "no-store"

    def unavailable(_):
        raise sqlite3.OperationalError("test database unavailable")

    monkeypatch.setattr(app, "query", unavailable)
    assert client.get("/api/health/live").status_code == 200
    response = client.get("/api/health/ready")
    assert response.status_code == 503 and response.json() == {"ok": False}
