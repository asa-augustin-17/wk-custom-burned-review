/** Up to the last 10 session results as pass/fail dots, newest on the right. */
export function ResultDots({ results }: { results: ('pass' | 'fail')[] }) {
  if (!results.length) return null;
  return (
    <span className="result-dots" role="img" aria-label={`Recent sessions, oldest first: ${results.join(', ')}`}>
      {results.map((r, i) => (
        <span key={i} className={`dot ${r}`} title={r === 'pass' ? 'Passed' : 'Failed'} />
      ))}
    </span>
  );
}
