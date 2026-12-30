import ReactMarkdown from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkMath from 'remark-math';
import 'katex/dist/katex.min.css';

// Short text with $...$ and $$...$$ math, for places such as a flash card button where block
// elements are not allowed: paragraphs become spans.
const components = { p: 'span' as const };

export default function MathText({ children }: { children: string }) {
  return (
    <ReactMarkdown remarkPlugins={[remarkMath]} rehypePlugins={[[rehypeKatex, { throwOnError: false }]]} components={components}>
      {children}
    </ReactMarkdown>
  );
}
