type Part = { method: 'cash' | 'card'; amount: number };
type Operation = 'take' | 'remove';

export async function requestDemoClaim(
  request: (body: Record<string, unknown>) => Promise<unknown>,
  draft: string,
  session: string,
  location: string | undefined,
  previous: readonly Part[],
  operation: Operation,
  part: Part,
): Promise<boolean> {
  if (!location || !session || !draft || !Number.isSafeInteger(part.amount) || part.amount <= 0) return false;
  const summarize = ({ method, amount }: Part) => ({ method, amount });
  try {
    const reply = await request({ session, location, operation, previous: previous.map(summarize), part: summarize(part) });
    if (!reply || typeof reply !== 'object') return false;
    const r = reply as Record<string, unknown>;
    return r.granted === true && r.draft === draft && r.session === session &&
      r.method === part.method && r.amount === part.amount && r.operation === operation &&
      r.count === previous.length + (operation === 'take' ? 1 : -1);
  } catch {
    // A failed read can mean the server already committed. Never retry a payment here.
    return false;
  }
}
