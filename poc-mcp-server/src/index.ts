import { WorkerEntrypoint } from 'cloudflare:workers'
import { ProxyToSelf } from 'workers-mcp'

export class MyDurableObject {
  constructor(private state: DurableObjectState, private env: Env) {}

  /**
   * Handles requests to the Durable Object.
   * - GET: Returns the current count
   * - POST: Increments the count
   */
  async fetch(request: Request): Promise<Response> {
    // Get current count or initialize to 0
    let count = Number(await this.state.storage.get('count')) || 0;

    if (request.method === 'POST') {
      // Increment the count
      count++;
      // Store the new value
      await this.state.storage.put('count', count);
      return new Response(JSON.stringify({ count }), {
        headers: { 'Content-Type': 'application/json' }
      });
    } else {
      // Return current count
      return new Response(JSON.stringify({ count }), {
        headers: { 'Content-Type': 'application/json' }
      });
    }
  }
}

export default class MyWorker extends WorkerEntrypoint<Env> {
  /**
   * A warm, friendly greeting from your new Workers MCP server.
   * @param name {string} the name of the person we are greeting.
   * @return {string} the contents of our greeting.
   */
  sayHello(name: string) {
    return `Hello from an MCP Worker, ${name}!`
  }

  /**
   * Get the Durable Object stub for a given ID.
   * @param id {string} the ID to use for the Durable Object instance.
   * @return {DurableObjectStub} a stub for interacting with the Durable Object.
   */
  getDurableObject(id: string) {
    const objId = this.env.MY_DURABLE_OBJECT.idFromName(id);
    return this.env.MY_DURABLE_OBJECT.get(objId);
  }

  /**
   * @ignore
   **/
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // Log incoming request headers for debugging
    console.log('Incoming request headers:', request.headers);

    // Check for shared secret
    const sharedSecret = this.env.SHARED_SECRET;
    const incomingSecret = request.headers.get('X-Shared-Secret');

    if (incomingSecret !== sharedSecret) {
      // Return debug information
      return new Response(JSON.stringify({
        error: 'Unauthorized - shared secret mismatch',
        expected: sharedSecret,
        received: incomingSecret
      }), { status: 401, headers: { 'Content-Type': 'application/json' } });
    }

    // Handle requests to /counter/* specially
    if (url.pathname.startsWith('/counter/')) {
      const id = url.pathname.split('/')[2];
      if (!id) {
        return new Response('Counter ID required', { status: 400 });
      }
      const obj = this.getDurableObject(id);
      return obj.fetch(request);
    }

    // Handle other requests
    return new ProxyToSelf(this).fetch(request);
  }
}
