import React, { useEffect, useRef, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faCommentDots, faChevronDown, faChevronUp, faPaperPlane } from "@fortawesome/free-solid-svg-icons";

export default function OnlineGameChat({ view, controller, ownName, playAudio }) {
  const [expanded, setExpanded] = useState(false);
  const [muted, setMuted] = useState(false);
  const [draft, setDraft] = useState("");
  const [sound, setSound] = useState(false);
  const [seen, setSeen] = useState(0);
  const messages = view.chat || [];
  const last = messages[messages.length - 1]?.id || 0;
  const list = useRef(null);
  const lastAudio = useRef(last);
  useEffect(() => {
    const incoming = messages.some(line => line.id > lastAudio.current && line.username.toLowerCase() !== (ownName || "").toLowerCase());
    lastAudio.current = last;
    if (incoming && sound && !muted && view.connected && playAudio) playAudio("notification");
  }, [last, messages, ownName, sound, muted, view.connected, playAudio]);
  const unread = muted ? 0 : messages.filter(line => line.id > seen && line.username.toLowerCase() !== (ownName || "").toLowerCase()).length;
  useEffect(() => {
    if (expanded || muted) setSeen(last);
    if (expanded && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [expanded, muted, last]);
  const send = async event => {
    event.preventDefault();
    if (await controller.sendChat(draft)) setDraft(value => value === draft ? "" : value);
  };
  const enabled = view.phase === "playing" && view.connected && !muted;
  return <section className="lp-chat">
    <button type="button" className="lp-chat-toggle" aria-expanded={expanded} onClick={() => setExpanded(v => !v)}>
      <FontAwesomeIcon icon={faCommentDots} /><span>Game chat</span>
      {unread > 0 && <span className="lp-chat-unread">{unread}</span>}
      <FontAwesomeIcon icon={expanded ? faChevronUp : faChevronDown} />
    </button>
    {expanded && <div className="lp-chat-body">
      <label className="lp-chat-mute"><input type="checkbox" checked={muted} onChange={event => setMuted(event.target.checked)} /> Mute chat locally</label>
      {!muted && <>
        <label className="lp-chat-mute"><input type="checkbox" checked={sound} onChange={event => setSound(event.target.checked)} /> Chat notification sound</label>
        <div className="lp-chat-messages" role="log" aria-label="Game messages" ref={list}>
          {messages.length ? messages.map(line => <div key={line.id} className="lp-chat-line"><strong>{line.username}</strong><span>{line.text}</span></div>) : <small>No messages yet.</small>}
        </div>
        {view.phase === "playing" && <form onSubmit={send} className="lp-chat-compose">
          <input aria-label="Chat message" value={draft} maxLength={140} placeholder="Message opponent" disabled={!enabled} onChange={event => setDraft(event.target.value)} />
          <button type="submit" aria-label="Send message" disabled={!enabled || view.chatSending || !draft.trim()}><FontAwesomeIcon icon={faPaperPlane} /></button>
        </form>}
        {view.chatError && <small role="status">{view.chatError}</small>}
      </>}
    </div>}
  </section>;
}
