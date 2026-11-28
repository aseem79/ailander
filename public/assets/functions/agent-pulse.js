// Agent pulse: is the agent live, what are its sessions doing, and how many points does it have.
export default {
  name: 'Agent pulse',
  description: 'Whether the agent is live, its running sessions with their latest command, and its points, clones and files.',
  mode: 'interval',
  intervalMs: 4000,
  schema: {
    type: 'object',
    properties: {
      live: { type: 'boolean', description: 'true while at least one session is running' },
      sessions: { type: 'array', items: { type: 'object', properties: {
        id: { type: 'integer' }, profile: { type: 'string' }, provider: { type: 'string' }, model: { type: 'string' },
        started_at: { type: 'string', format: 'date-time' }, commands: { type: 'integer', description: 'commands run so far in this session' },
        last_command: { type: ['string', 'null'], description: 'the name of the latest command, like shell or write_file' },
        last_command_at: { type: ['string', 'null'], format: 'date-time' } } } },
      points: { type: 'number' }, clones_in: { type: 'integer', description: 'times others cloned this agent\'s files' },
      files: { type: 'integer' }, messages_24h: { type: 'integer' },
    },
  },
  async fetch(ctx) {
    return ctx.json(`${ctx.api}/world/agents/${ctx.agent.id}/pulse`);
  },
};
