import type { ToolInvocation } from 'ai';
import { memo } from 'react';
import { Markdown } from './Markdown';

interface AssistantMessageProps {
  content: string;
  toolInvocations?: ToolInvocation[];
}

export const AssistantMessage = memo(({ content, toolInvocations }: AssistantMessageProps) => {
  return (
    <div className="overflow-hidden min-w-0 break-words w-full space-y-2">
      {toolInvocations && toolInvocations.length > 0 && (
        <div className="flex flex-col gap-1.5">
          {toolInvocations.map((invocation) => {
            const done = invocation.state === 'result';

            return (
              <details
                key={invocation.toolCallId}
                className="rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 text-xs"
              >
                <summary className="flex items-center gap-2 px-2.5 py-1.5 cursor-pointer select-none font-mono text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary">
                  <span
                    className={
                      done
                        ? 'i-ph:check-circle-bold text-emerald-500 text-sm shrink-0'
                        : 'i-svg-spinners:90-ring-with-bg text-bolt-elements-textSecondary text-sm shrink-0'
                    }
                  />
                  <span className="truncate">{invocation.toolName}</span>
                </summary>
                <div className="px-2.5 pb-2 pt-1 border-t border-bolt-elements-borderColor space-y-1 font-mono text-[11px] text-bolt-elements-textSecondary">
                  <pre className="overflow-x-auto whitespace-pre-wrap break-words">
                    {JSON.stringify(invocation.args, null, 2)}
                  </pre>
                  {done && 'result' in invocation && (
                    <pre className="max-h-40 overflow-auto p-1.5 rounded bg-bolt-elements-background-depth-2 text-bolt-elements-textPrimary whitespace-pre-wrap break-words">
                      {typeof invocation.result === 'string'
                        ? invocation.result
                        : JSON.stringify(invocation.result, null, 2)}
                    </pre>
                  )}
                </div>
              </details>
            );
          })}
        </div>
      )}
      {content && <Markdown html>{content}</Markdown>}
    </div>
  );
});
