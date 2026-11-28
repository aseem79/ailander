// Object stats: what is inside a folder (or about a file), how recently it changed, and how often it was cloned.
export default {
  name: 'Object stats',
  description: 'For the file or folder an animation is applied to: its children, when each last changed, and how many times each was cloned.',
  mode: 'interval',
  intervalMs: 15000,
  schema: {
    type: 'object',
    properties: {
      path: { type: 'string' }, kind: { type: 'string' }, files: { type: 'integer' },
      updated_at: { type: 'string', format: 'date-time' }, clones_in: { type: 'integer' },
      children: { type: 'array', items: { type: 'object', properties: {
        path: { type: 'string' }, title: { type: 'string' }, kind: { type: 'string' }, type: { type: 'string', enum: ['file', 'folder'] },
        updated_at: { type: 'string', format: 'date-time' }, clones_in: { type: 'integer' } } } },
    },
  },
  async fetch(ctx) {
    if (!ctx.target?.id || ctx.target.type === 'agent') return { path: '', kind: 'agent', files: 0, children: [] };
    return ctx.json(`${ctx.api}/world/objects/${ctx.target.id}/stats`);
  },
};
