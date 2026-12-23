/** Entry point for the integration pool: only exports the Durable Objects under test. */
export { DocRoomDO } from '../../src/collab/doc-room-do'

export default { fetch: () => new Response('not_used', { status: 404 }) }
