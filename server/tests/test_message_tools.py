"""Message pins and explicit unread markers share conversation ACLs."""
from atrium import db
from test_roles import bearer, make_channel, server, uid
from test_message_search import insert


def test_pin_and_manual_unread(server):
    client, people, _ = server
    admin, reader = bearer(people["admin"]), bearer(people["alice"])
    room = make_channel(client, people["admin"], "tools")["id"]
    for mid in ("a", "b", "c"):
        insert("messages", room, uid(people, "admin"), mid, mid)
    pins = f"/api/channels/{room}/pins"
    assert client.put(pins + "/b", headers=reader, json={"pinned": True}).status_code == 403
    assert client.put(pins + "/b", headers=admin, json={"pinned": True}).is_success
    assert [m["id"] for m in client.get(pins, headers=reader).json()] == ["b"]
    marker = client.post("/api/messages/b/unread", headers=reader).json()
    assert (marker["first"], marker["count"]) == ("b", 2)
    def read(token=None):
        assert client.post("/api/read", headers=reader, json={"conversationId": room, "at": db.now_ms(), "marker": token}).is_success
    read()
    assert client.get("/api/bootstrap", headers=reader).json()["firstUnread"][room] == "b"
    newer = client.post("/api/messages/c/unread", headers=reader).json()
    read(marker["token"])
    assert client.get("/api/bootstrap", headers=reader).json()["firstUnread"][room] == "c"
    read(newer["token"])
    assert room not in client.get("/api/bootstrap", headers=reader).json()["unread"]
    assert client.put(f"/api/channels/{room}/access", headers=admin, json={"private": True, "userIds": []}).is_success
    assert client.get(pins, headers=reader).status_code == 404
    assert client.post("/api/messages/c/unread", headers=reader).status_code == 404
    db.execute("DELETE FROM messages WHERE id='b'")
    assert client.get(pins, headers=admin).json() == []


def test_channel_mute_bootstrap_expiry_and_compatibility(server, monkeypatch):
    import asyncio
    from atrium import channels

    client, people, emits = server
    room = make_channel(client, people["admin"], "quiet")["id"]
    headers = bearer(people["alice"])
    endpoint = f"/api/channels/{room}/mute"
    now = db.now_ms()
    monkeypatch.setattr(channels, "now_ms", lambda: now)

    def bootstrap():
        return client.get("/api/bootstrap", headers=headers).json()

    # Pre-upgrade clients expect an array. A permanent mute can then be made temporary.
    assert client.put(endpoint, headers=headers, json={"muted": True}).json() == [room]
    assert bootstrap()["mutedUntil"] == {}
    assert client.put(endpoint, headers=headers, json={"muted": True, "minutes": -1}).status_code == 422
    state = client.put(endpoint + "?details=1", headers=headers, json={"muted": True, "minutes": 15}).json()
    assert state == {"mutedChannels": [room], "muteTime": now, "mutedUntil": {room: now + 900_000}}
    assert emits.to_user("channels:muted", uid(people, "alice"))[-1] == ([room], {"mutedUntil": state["mutedUntil"], "muteTime": now})
    assert not emits.to_user("channels:muted", uid(people, "bob"))
    db.init_db()
    now += 899_999
    assert bootstrap()["mutedUntil"] == state["mutedUntil"]
    # Reconnect at the boundary, before the background sweep has had a chance to run.
    now += 1
    assert bootstrap()["mutedChannels"] == []
    asyncio.run(channels.expire_mutes())
    assert emits.to_user("channels:muted", uid(people, "alice"))[-1][0] == []
    assert not db.query("SELECT * FROM channel_mutes WHERE channel_id=?", (room,))

    client.put(endpoint, headers=headers, json={"muted": True, "minutes": 15}).raise_for_status()
    client.put(endpoint, headers=headers, json={"muted": True}).raise_for_status()
    now += 1_000_000
    asyncio.run(channels.expire_mutes())
    assert bootstrap()["mutedChannels"] == [room] and bootstrap()["mutedUntil"] == {}
    assert client.put(endpoint, headers=headers, json={"muted": False}).json() == []
    private = make_channel(client, people["admin"], "secret", private=True)["id"]
    assert client.put(f"/api/channels/{private}/mute", headers=headers, json={"muted": True, "minutes": 60}).status_code == 404
