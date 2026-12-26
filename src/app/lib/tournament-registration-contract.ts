export type TournamentRegistrationContract = 'legacy' | 'generation_v1' | 'unsupported';

/** Only documents without the version field are eligible for the Legacy contract. */
export function resolveTournamentRegistrationContract(tournament: unknown): TournamentRegistrationContract {
  if (!tournament || typeof tournament !== 'object' || Array.isArray(tournament)) return 'unsupported';
  const data = tournament as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(data, 'registrationGenerationVersion')) return 'legacy';
  return data.registrationGenerationVersion === 1 ? 'generation_v1' : 'unsupported';
}
