import { memo } from 'react';
import { Markdown } from './Markdown';

interface AssistantMessageProps {
  content: string;
}

export const AssistantMessage = memo(({ content }: AssistantMessageProps) => {
  return (
    <div className="overflow-hidden min-w-0 break-words w-full">
      <Markdown html>{content}</Markdown>
    </div>
  );
});
