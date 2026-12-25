import { Check, CircleAlert, Copy } from "lucide-react";
import { useEffect, useState } from "react";

export function ConversationMessageCopy({ text, reply = false }: { text: string; reply?: boolean }) {
  const [feedback, setFeedback] = useState("");

  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(""), 1500);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback("已复制");
    } catch {
      setFeedback("复制失败");
    }
  }

  const Icon = feedback === "已复制" ? Check : feedback === "复制失败" ? CircleAlert : Copy;
  return <>
    <button type="button" className="conversation-reply-copy" aria-label={reply ? "复制回复内容" : "复制消息"}
      title={feedback || "复制"} onClick={() => void copy()}>
      <Icon size={13} aria-hidden />
    </button>
    <span className="sr-only" aria-live="polite">{feedback}</span>
  </>;
}

export function DiscussionUserMessage({ text, label = "你", status }: { text: string; label?: string; status?: string }) {
  return <article className="discussion-user">
    <strong>{label}</strong>
    <p>{text}</p>
    <div className="conversation-user-footer">
      {status && <small className="message-state">{status}</small>}
      <ConversationMessageCopy text={text} />
    </div>
  </article>;
}
