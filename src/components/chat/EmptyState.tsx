import { FileText, Sparkles } from "lucide-react";

interface EmptyStateProps {
  onSuggestion?: (text: string) => void;
}

const SUGGESTIONS = [
  "Summarize a topic in simple terms",
  "Draft a professional email",
  "Create a 7-day study plan",
];

export function EmptyState({ onSuggestion }: EmptyStateProps) {
  return (
    <div className="empty-state" role="region" aria-label="Start a conversation">
      <div className="empty-icon" aria-hidden="true">
        <FileText size={26} />
        <span className="empty-icon-spark">
          <Sparkles size={13} />
        </span>
      </div>
      <h2 className="empty-title">Kand - CB</h2>
      <p className="empty-subtitle">Your clean, document-style AI chat and image workspace.</p>
      <p className="empty-hint">
        Ask a question, or switch to <strong>Image</strong> to create a picture · Select any text
        in a reply to ask about it.
      </p>
      {onSuggestion && (
        <div className="suggestion-list" aria-label="Suggested prompts">
          {SUGGESTIONS.map((suggestion) => (
            <button
              key={suggestion}
              type="button"
              className="suggestion-chip"
              onClick={() => onSuggestion(suggestion)}
            >
              {suggestion}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
