"""State convergence after lost acknowledgements, EOFs, reconnects and overlapping handlers."""
import asyncio
import threading

import pytest

from atrium import channels, db, realtime as rt
from atrium.errors import Rejected


@pytest.fixture
def lab(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "state.db")
    monkeypatch.setattr(db, "_db", threading.local())
    db.init_db()
    for name in ("online", "voice", "calls", "voice_pending"):
        monkeypatch.setattr(rt, name, {})
    with db.connect_db() as conn:
        conn.executemany(
            "INSERT INTO users (id,name,name_key,password_hash,color,created_at,is_admin) VALUES(?,?,?,?,?,?,?)",
            [(str(i), f"u{i}", f"u{i}", "placeholder", "#eee", 1, int(i == 0)) for i in range(100)],
        )
        conn.execute("INSERT INTO dms (id,created_at) VALUES('dm',1)")
        conn.executemany("INSERT INTO dm_members (dm_id,user_id,joined_at) VALUES('dm',?,1)", [("0",), ("1",)])
        conn.execute("INSERT INTO uploads (id,user_id,width,height,created_at) VALUES('test.webp','0',5,5,1)")
    rt.online.update({str(i): str(i) for i in range(100)})
    emits = []

    async def session(sid):
        return {"user": {"id": sid.split("-")[0]}}

    async def emit(*args, **kwargs):
        emits.append((args, kwargs))

    monkeypatch.setattr(rt.sio, "get_session", session)
    monkeypatch.setattr(rt.sio, "emit", emit)
    room = db.query("SELECT id FROM channels WHERE kind = 'voice' LIMIT 1")[0]["id"]
    yield room, emits
    db.connect_db().close()


@pytest.mark.parametrize("dm", [True, False])
def test_one_message_and_single_attachment_across_retries(lab, dm):
    room, emits = lab
    key = {"dmId": "dm"} if dm else {"channelId": room}
    table = "dm_messages" if dm else "messages"
    send = rt.dm_send if dm else rt.message_send
    payload = {**key, "clientMessageId": "retry-test", "content": "hello", "attachments": ["test.webp"]}

    async def overlap():
        return await asyncio.gather(*(send("0", payload) for _ in range(10)))

    replies = asyncio.run(overlap())
    assert replies[0]["ok"] and all(r == replies[0] for r in replies)
    assert len(db.query(f"SELECT * FROM {table}")) == 1
    assert len([a for a, kw in emits if a[0] == "message:new"]) == 1
    assert db.query("SELECT scope FROM uploads")[0]["scope"] == ("dm:dm" if dm else f"channel:{room}")
    assert not asyncio.run(send("0", {**payload, "clientMessageId": "another"}))["ok"]
    db.init_db()  # existing installs and restarts keep receipts
    assert asyncio.run(send("0", payload)) == replies[0]
    # A late retry may acknowledge a delivery but may never resurrect deleted content.
    db.execute(f"DELETE FROM {table}")
    assert asyncio.run(send("0", payload)) == {"ok": True, "message": None}
    assert not db.query(f"SELECT * FROM {table}")


def test_receipt_scoped_to_account_conversation_and_current_access(lab):
    room, _ = lab
    data = {"clientMessageId": "same-key", "content": "hello", "channelId": room}
    first = asyncio.run(rt.message_send("0", data))
    second = asyncio.run(rt.message_send("1", data))
    third = asyncio.run(rt.dm_send("0", {**data, "dmId": "dm"}))
    fourth = asyncio.run(rt.message_send("0", {**data, "clientMessageId": "another"}))
    assert len({r["message"]["id"] for r in (first, second, third, fourth)}) == 4
    db.execute("UPDATE channels SET private = 1 WHERE id = ?", (room,))
    assert not asyncio.run(rt.message_send("1", data))["ok"]
    for bad in ("", "a" * 129, {}, 5):
        assert not asyncio.run(rt.message_send("0", {**data, "clientMessageId": bad}))["ok"]
    # Older clients remain supported and identical text is not a deduplication key.
    legacy = {"content": "hello", "channelId": room}
    assert asyncio.run(rt.message_send("0", legacy)) != asyncio.run(rt.message_send("0", legacy))


def test_claim_failure_rolls_back_message_and_receipt(lab, monkeypatch):
    room, emits = lab
    claim = rt.claim_uploads

    def fail(*args):
        claim(*args)
        raise Rejected("fileMissing", "gone")

    monkeypatch.setattr(rt, "claim_uploads", fail)
    payload = {"channelId": room, "clientMessageId": "send-1", "attachments": ["test.webp"]}
    assert not asyncio.run(rt.message_send("0", payload))["ok"]
    assert not db.query("SELECT id FROM messages")
    assert not db.query("SELECT * FROM message_receipts")
    assert db.query("SELECT scope FROM uploads")[0]["scope"] is None
    assert not emits


def test_decline_survives_transport_loss_relay_switch_and_server_restart(lab):
    async def scenario():
        args = {"channelId": "dm"}
        await rt.voice_join("0", args)
        initial = rt.call_payload("dm")
        assert initial["ringing"] == ["1"]
        await rt.call_decline("1", {"dmId": "dm", "callId": initial["callId"]})
        await rt.disconnect("0")
        assert not rt.call_payload("dm")["participants"]
        await rt.voice_join("0-other", args)  # legacy client within the grace period
        assert rt.call_payload("dm")["callId"] == initial["callId"]
        assert not rt.call_payload("dm")["ringing"]
        await rt.voice_leave("0-other", {"resume": True})
        await rt.voice_join("0-other", {**args, "resume": True})
        assert not rt.call_payload("dm")["ringing"]
        await rt.voice_leave("0-other")
        assert "dm" not in rt.calls
        # No server-side call record after an API restart. Only explicit fresh calls invite.
        await rt.voice_join("0", {**args, "resume": True})
        assert not rt.call_payload("dm")["ringing"]
        await rt.voice_leave("0")
        await rt.voice_join("0", {**args, "resume": False})
        assert rt.call_payload("dm")["callId"] != initial["callId"]
        await rt.call_decline("1", {"dmId": "dm", "callId": initial["callId"]})
        assert rt.call_payload("dm")["ringing"] == ["1"]
        await rt.voice_leave("0")

    asyncio.run(scenario())


def test_rejoin_independent_of_update_flood_and_concurrent_hangup(lab, monkeypatch):
    room, _ = lab

    async def race(event, *args, **kwargs):
        if event == "voice:moved":
            await rt.voice_leave("0-third")

    async def scenario():
        args = {"channelId": room}
        assert (await rt.voice_join("0", args))["ok"]
        for i in range(29):
            await rt.voice_update("0", {"muted": not i % 2})
        await rt.disconnect("0")
        assert (await rt.voice_join("0-other", {**args, "video": True}))["ok"]
        assert rt.voice["0-other"]["video"]
        monkeypatch.setattr(rt.sio, "emit", race)
        assert (await rt.voice_join("0-third", args))["code"] == "superseded"
        assert not rt.voice
        monkeypatch.setattr(rt.VOICE_JOINS_BY_USER, "wait", lambda _: 3)
        assert (await rt.voice_join("0", args))["retryAfter"] == 3

    asyncio.run(scenario())


def test_batch_voice_visibility_and_unread_boundaries(lab):
    room, emits = lab
    conn = db.connect_db()
    with conn:
        conn.execute("UPDATE channels SET private = 1 WHERE id = ?", (room,))
        conn.execute("INSERT INTO channel_users(channel_id,user_id) VALUES(?, '1')", (room,))
        conn.executemany("INSERT INTO channels(id,name,kind,position,created_at) VALUES(?,?,'text',1,1)",
                         [(f"ch{i}", f"ch{i}") for i in range(96)])
        conn.executemany("INSERT INTO messages (id,channel_id,user_id,content,created_at) VALUES(?,?,'0',?,?)",
                         [(f"m{i:03}", room, "<@1>" if i in (0, 109) else "text", i + 2) for i in range(110)])
    rt.voice["0"] = {"userId": "0", "channelId": room, "kind": "channel"}
    trace = []
    conn.set_trace_callback(trace.append)
    try:
        asyncio.run(rt.send_voice_state())
        assert len(trace) <= 10
        assert len(emits) == 2
        visible = [kw["to"] for args, kw in emits if args[1]]
        assert len(visible) == 1 and set(visible[0]) == {"user:0", "user:1"}
        trace.clear()
        result = channels.unread_snapshot({"id": "1", "createdAt": 1})
        assert len(trace) <= 12
        assert result["firstUnread"][room] == "m000"
        assert result["unread"][room] == 99 and result["mentions"][room] == 1
        assert not channels.unread_snapshot({"id": "2", "createdAt": 1})["unread"]
    finally:
        conn.set_trace_callback(None)


def test_concurrent_distinct_bodies_cannot_borrow_a_receipt_or_resurrect_deleted_content(lab):
    room, emits = lab

    async def collision():
        key = {"channelId": room, "clientMessageId": "collision"}
        return await asyncio.gather(
            rt.message_send("0", {**key, "content": "first"}),
            rt.message_send("0", {**key, "content": "second"}),
        )

    results = asyncio.run(collision())
    assert [r.get("code") for r in results if not r["ok"]] == ["messageKeyConflict"]
    accepted = next(r["message"] for r in results if r["ok"])
    assert [args[1] for args, _ in emits if args[0] == "message:new"] == [accepted]
    assert db.query("SELECT content FROM messages") == [{"content": accepted["content"]}]
    payload = {"channelId": room, "clientMessageId": "collision", "content": accepted["content"]}
    db.execute("UPDATE messages SET content = 'updated'")
    assert asyncio.run(rt.message_send("0", payload))["message"]["content"] == "updated"
    for change in ({"attachments": ["test.webp"]}, {"gifId": "gif"}, {"stickerId": "sticker"}, {"replyTo": "message"}):
        assert asyncio.run(rt.message_send("0", {**payload, **change}))["code"] == "messageKeyConflict"
    db.execute("DELETE FROM channels WHERE id = ?", (room,))
    assert not db.query("SELECT * FROM message_receipts")


def test_private_room_groups_recomputed_on_each_access_change(lab):
    room, emits = lab
    rt.voice["0"] = {"userId": "0", "channelId": room, "kind": "channel"}
    with db.connect_db() as conn:
        conn.execute("UPDATE channels SET private = 1 WHERE id = ?", (room,))
        conn.execute("INSERT INTO roles(id, name, position, permissions, created_at) VALUES ('all','all',1,?,1)", ('["seeAllChannels"]',))
        conn.execute("INSERT INTO roles(id, name, position, created_at) VALUES ('one','one',2,1)")
        conn.execute("INSERT INTO channel_roles(channel_id,role_id) VALUES(?, 'one')", (room,))
        conn.execute("INSERT INTO channel_users(channel_id,user_id) VALUES(?, '3')", (room,))
        conn.executemany("INSERT INTO user_roles(role_id, user_id) VALUES(?, ?)", [("all", "1"), ("one", "2")])

    def viewers():
        emits.clear()
        asyncio.run(rt.send_voice_state())
        return {u for args, kwargs in emits if args[1] for u in kwargs["to"]}

    assert viewers() == {"user:0", "user:1", "user:2", "user:3"}
    db.execute("DELETE FROM user_roles")
    db.execute("DELETE FROM channel_users")
    assert viewers() == {"user:0"}
