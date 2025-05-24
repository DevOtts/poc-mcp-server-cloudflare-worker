# Cloudflare Worker with MCP and Durable Objects

This project demonstrates a Cloudflare Worker setup using the `workers-mcp` library to expose methods via the Model Context Protocol (MCP) and utilizes Durable Objects for persistent state.

## Key Concepts

### 1. Project Structure & Configuration (`wrangler.jsonc`)

The `wrangler.jsonc` file is crucial for configuring your Cloudflare Worker. Key fields include:

*   `"name"`: The name of your Worker.
*   `"main"`: The entrypoint file for your Worker (e.g., `"src/index.ts"`).
*   `"compatibility_date"`: Ensures your Worker uses a specific version of the Workers runtime API.
*   `"durable_objects"`: Defines bindings for your Durable Object classes.
    *   `"bindings"`: An array where each object links a `class_name` (your Durable Object class in the code) to a `name` (how you access it via `env` in your Worker).

    ```json
    {
      "name": "poc-mcp-server",
      "main": "src/index.ts",
      "compatibility_date": "2024-03-23",
      "durable_objects": {
        "bindings": [
          {
            "class_name": "MyDurableObject",
            "name": "MY_DURABLE_OBJECT"
          }
        ]
      }
    }
    ```

### 2. Worker Entrypoint (`src/index.ts`)

Your main Worker logic resides in a class that typically extends `WorkerEntrypoint`.

*   **`fetch(request: Request)` method**: This is the primary entry point for all HTTP requests to your Worker. It acts as a router. You can inspect `request.url`, `request.method`, etc., to decide how to handle the request.
*   **Environment Variables (`Env`)**: Defined in `src/types.d.ts` and `wrangler.jsonc` (for bindings like Durable Objects) or in the Cloudflare dashboard (for secrets like `SHARED_SECRET`). Accessed via `this.env`.

    ```typescript
    // src/types.d.ts
    interface Env {
      MY_DURABLE_OBJECT: DurableObjectNamespace;
      SHARED_SECRET: string;
    }

    // src/index.ts
    export default class MyWorker extends WorkerEntrypoint<Env> {
      async fetch(request: Request): Promise<Response> {
        const url = new URL(request.url);

        if (url.pathname.startsWith('/counter/')) {
          // ... forward to Durable Object
        }
        // ... other routes

        // Default to MCP calls
        return new ProxyToSelf(this).fetch(request);
      }
    }
    ```

### 3. Durable Objects

Durable Objects provide strongly consistent, single-threaded storage and compute for your Workers.

*   **Class Definition**: You define a class (e.g., `MyDurableObject`). It has a constructor that receives `DurableObjectState` and `Env`.
*   **`fetch(request: Request)` method**: Each Durable Object instance has its own `fetch` method to handle requests routed to it.
*   **State**: Accessed via `this.state.storage` (e.g., `this.state.storage.get('key')`, `this.state.storage.put('key', value)`).
*   **Instantiation**: You don't directly `new` a Durable Object from your Worker. Instead, you get a "stub" to it:
    *   `idFromName(name: string)`: Creates a unique, deterministic ID for an object based on a string name.
    *   `get(id: DurableObjectId)`: Retrieves a stub for the Durable Object with that ID. Cloudflare ensures only one instance of this object exists globally.

    ```typescript
    // src/index.ts
    export class MyDurableObject {
      constructor(private state: DurableObjectState, private env: Env) {}

      async fetch(request: Request): Promise<Response> {
        let count = Number(await this.state.storage.get('count')) || 0;
        if (request.method === 'POST') {
          count++;
          await this.state.storage.put('count', count);
        }
        return new Response(JSON.stringify({ count }), {
          headers: { 'Content-Type': 'application/json' }
        });
      }
    }
    ```

### 4. `workers-mcp` and `ProxyToSelf`

The `workers-mcp` library helps expose your Worker's methods as MCP endpoints.

*   **`ProxyToSelf`**: This utility class takes your Worker instance (`this`) and handles incoming MCP requests. It typically routes requests made to an `/mcp` endpoint on your Worker.
*   **MCP Method Calls**: To call a method (e.g., `sayHello`) on your Worker via MCP:
    *   Send a `POST` request to `https://<your-worker-url>/mcp`.
    *   `Content-Type: application/json`.
    *   `X-Shared-Secret` header: Must contain the `SHARED_SECRET` value defined in your environment.
    *   Request body: A JSON object like `{"method": "methodName", "args": ["arg1", "arg2"]}`.

    ```typescript
    // In MyWorker class
    sayHello(name: string) {
      return `Hello from an MCP Worker, ${name}!`;
    }

    // In MyWorker.fetch()
    return new ProxyToSelf(this).fetch(request);
    ```

### 5. Accessing Durable Objects from Worker Methods

Worker methods (like those called via MCP) can interact with Durable Objects.

```typescript
// src/index.ts
export default class MyWorker extends WorkerEntrypoint<Env> {
  // ...

  getDurableObject(id: string): DurableObjectStub {
    const objId = this.env.MY_DURABLE_OBJECT.idFromName(id);
    return this.env.MY_DURABLE_OBJECT.get(objId);
  }

  async sayHelloWithCount(name: string, counterId: string) {
    const doStub = this.getDurableObject(counterId);
    // Make a request to the Durable Object's fetch method
    const doResponse = await doStub.fetch(new Request(`http://do/${counterId}`, { method: 'GET' }));
    const data: { count: number } = await doResponse.json();

    return `Hello, ${name}! Counter '${counterId}' has value: ${data.count}.`;
  }

  // ...
}
```

## Q&A Learning

> **User Question:** what the DurableObject does?
**Answer:**
Durable Objects are a Cloudflare Workers feature that provides:
1.  **Consistent storage**: A way to store data that remains consistent even across multiple requests.
2.  **Global uniqueness**: Each Durable Object instance is unique and only runs in one location worldwide for a given ID.
3.  **Coordination**: They can be used to coordinate between multiple Workers or clients.

Initially, our `MyDurableObject` was very basic:
```typescript
// src/index.ts
export class MyDurableObject {
  constructor(private state: DurableObjectState, private env: Env) {}

  async fetch(request: Request): Promise<Response> {
    return new Response('Hello from MyDurableObject!');
  }
}
```
We enhanced it to be a persistent counter:
```typescript
// src/index.ts
export class MyDurableObject {
  constructor(private state: DurableObjectState, private env: Env) {}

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
```
This enhanced Durable Object does:
1.  **State Management**: Maintains a persistent counter using `this.state.storage`.
2.  **API Endpoints**:
    *   `GET /counter/{id}`: Returns the current count for that ID.
    *   `POST /counter/{id}`: Increments the counter for that ID.

---

> **User Question:** So, let me see if I understand. every call will go to this `fetch` function? So if we want the endpoint /Scale, we need to add another if in `fetch`?
**Answer:**
Yes, exactly! The `fetch` function in the Worker class (`MyWorker`) is like the main router/entry point for all HTTP requests to your Worker.
If you want to add a new endpoint `/scale`, you would add another condition in the `fetch` method of `MyWorker`. Example:
```typescript
// src/index.ts (in MyWorker class)
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // Handle requests to /counter/* specially
    if (url.pathname.startsWith('/counter/')) {
      const id = url.pathname.split('/')[2];
      if (!id) {
        return new Response('Counter ID required', { status: 400 });
      }
      const obj = this.getDurableObject(id);
      return obj.fetch(request); // Forwards to MyDurableObject's fetch
    }

    // Handle /scale endpoint
    if (url.pathname === '/scale') {
      return new Response(JSON.stringify({
        message: "This is the scale endpoint"
      }), {
        headers: { 'Content-Type': 'application/json' }
      });
    }

    // Handle all MCP methods (like sayHello)
    return new ProxyToSelf(this).fetch(request);
  }
```

---

> **User Question:** and how the `fetch` in MyDurableObject is called?
**Answer:**
The `fetch` in `MyDurableObject` is called when we forward the request from the main Worker's `fetch`.
1.  A request comes to `/counter/test1` and hits the main Worker's `fetch`:
    ```typescript
    // src/index.ts (in MyWorker class)
    async fetch(request: Request): Promise<Response> {
      const url = new URL(request.url);
      if (url.pathname.startsWith('/counter/')) {
        const id = url.pathname.split('/')[2];  // gets "test1"
        // This line creates/gets the Durable Object instance stub
        const obj = this.getDurableObject(id);
        // This line forwards the request to the Durable Object's fetch
        return obj.fetch(request);
      }
      // ...
    }
    ```
2.  The `getDurableObject` method creates or gets an existing Durable Object instance stub:
    ```typescript
    // src/index.ts (in MyWorker class)
    getDurableObject(id: string) {
      const objId = this.env.MY_DURABLE_OBJECT.idFromName(id);
      return this.env.MY_DURABLE_OBJECT.get(objId);
    }
    ```
3.  The `obj.fetch(request)` call then invokes the `fetch` method defined within the `MyDurableObject` class.

---

> **User Question:** still don't get it. which line of `getDurableObject` calls the `fetch` on MyDurableObject, and how it knows from `this.env.MY_DURABLE_OBJECT` that it needs to call the `fetch` on MyDurableObject. What if we have more than one Durable object, for instance another class `MyDurableObjectSimple`
**Answer:**
The `getDurableObject` method itself *doesn't* call `fetch`. It only returns a "stub" (a reference or client object) to the Durable Object. The actual call to `fetch` happens in the Worker's `fetch` method with the line: `return obj.fetch(request);`
The connection between `this.env.MY_DURABLE_OBJECT` and the `MyDurableObject` class is established in `wrangler.jsonc`:
```json
// wrangler.jsonc
{
  "durable_objects": {
    "bindings": [
      {
        "class_name": "MyDurableObject",  // This links to the exported class name in your .ts file
        "name": "MY_DURABLE_OBJECT"       // This is how you access it in this.env
      }
      // If you had MySimpleDurableObject:
      // {
      //   "class_name": "MySimpleDurableObject",
      //   "name": "MY_SIMPLE_DURABLE_OBJECT"
      // }
    ]
  }
}
```
And you'd also define it in your `Env` interface in `src/types.d.ts`:
```typescript
// src/types.d.ts
interface Env {
  MY_DURABLE_OBJECT: DurableObjectNamespace;
  // MY_SIMPLE_DURABLE_OBJECT: DurableObjectNamespace; // If you added it
  SHARED_SECRET: string;
}
```
When you call `this.env.MY_DURABLE_OBJECT.get(objId)`, Cloudflare knows to instantiate (or get an existing instance of) the `MyDurableObject` class because of this binding chain in `wrangler.jsonc`. Then, `obj.fetch(request)` calls the `fetch` method *on that specific instance* of `MyDurableObject`.

---

> **User Question:** what about this ProxyToSelf, `return new ProxyToSelf(this).fetch(request);`. How can I call `sayHello`, and could I get the durable count inside the `sayHello`? How I could call `sayHello`?
**Answer:**
`ProxyToSelf` is part of `workers-mcp`. It handles HTTP requests (usually to an `/mcp` path) and converts them into method calls on your Worker instance (`this`).
To call `sayHello`:
1.  Make a `POST` request to `https://<your-worker-url>/mcp`.
2.  Set `Content-Type: application/json`.
3.  Include the `X-Shared-Secret` header with your secret.
4.  The request body should be JSON: `{"method": "sayHello", "args": ["YourName"]}`.

Example `curl` (replace `your-secret-here` with your actual secret):
```bash
curl -X POST https://poc-mcp-server.your-user.workers.dev/mcp \
-H "Content-Type: application/json" \
-H "X-Shared-Secret: [your-shared-key-on-devs-vars]" \
-d '{"method":"sayHello","args":["Fernando"]}'
```
(Initially, this returned "Unauthorized" because the `X-Shared-Secret` was missing or incorrect.)

Yes, you can get the durable count inside `sayHello`. The method needs to be `async`:
```typescript
// src/index.ts (in MyWorker class)
async sayHello(name: string /*, optionally an id for the counter */) {
  // Example: Get the counter value from a Durable Object instance named 'default'
  const counterIdToFetch = 'default'; // Or pass this as an argument
  const doStub = this.getDurableObject(counterIdToFetch);

  // Make a GET request to the Durable Object's fetch method
  // The URL here is for the DO's internal routing, can be anything valid.
  const doResponse = await doStub.fetch(new Request(`http://do-internal/counter/${counterIdToFetch}`, { method: 'GET' }));
  const data: { count?: number } = await doResponse.json(); // Assuming DO returns {count: number}

  const count = data.count !== undefined ? data.count : "N/A";

  return `Hello from an MCP Worker, ${name}! Counter '${counterIdToFetch}' value is ${count}.`;
}
```

---

> **User Question:** and how can we pass also an id to sayHello that will be an id to pass to durable?
**Answer:**
Modify the `sayHello` method signature and the call:
```typescript
// src/index.ts (in MyWorker class)
async sayHello(name: string, id: string) { // Added id parameter
  const doStub = this.getDurableObject(id); // Use the passed id
  const response = await doStub.fetch(new Request(`http://do-internal/counter/${id}`, { method: 'GET' }));
  const data: { count?: number } = await response.json();
  const count = data.count !== undefined ? data.count : "N/A";

  return `Hello from an MCP Worker, ${name}! The counter value for ID '${id}' is ${count}.`;
}
```
To call this, update the `args` in your MCP request:
```bash
curl -X POST https://poc-mcp-server.your-user.workers.dev/mcp \
-H "Content-Type: application/json" \
-H "X-Shared-Secret: [your-shared-key-on-devs-vars]" \
-d '{"method":"sayHello","args":["Fernando", "counterTestId"]}'
```

---

> **User Question:** great. last thing that isn't clear is about how sayHello get unauthorized without a SharedSecret. Where it says that it requires or not authentication?
**Answer:**
The "Unauthorized" error when using `ProxyToSelf` means the `X-Shared-Secret` header from your `curl` request either isn't reaching the Worker correctly or doesn't match the `SHARED_SECRET` value available in `this.env.SHARED_SECRET` within the Worker environment.

We modified the *main* `fetch` method in `MyWorker` to add debugging specifically for the shared secret check if we were to implement it *manually outside of `ProxyToSelf`*.
```typescript
// src/index.ts (in MyWorker class)
async fetch(request: Request): Promise<Response> {
  const url = new URL(request.url);

  // --- Manual Shared Secret Check Example (if NOT using ProxyToSelf for a path) ---
  // This section demonstrates how one might debug a manual secret check.
  // ProxyToSelf does its own internal check.
  if (url.pathname === '/some_protected_path_not_using_mcp_proxy') {
    console.log('Incoming request headers for /some_protected_path_not_using_mcp_proxy:', JSON.stringify(Object.fromEntries(request.headers)));
    const expectedSecret = this.env.SHARED_SECRET;
    const receivedSecret = request.headers.get('X-Shared-Secret');

    if (receivedSecret !== expectedSecret) {
      return new Response(JSON.stringify({
        error: 'Unauthorized - shared secret mismatch on /some_protected_path_not_using_mcp_proxy',
        expectedFromEnv: expectedSecret ? `env.SHARED_SECRET is set (length: ${expectedSecret.length})` : "env.SHARED_SECRET is NOT SET or empty",
        receivedInHeader: receivedSecret ? `Header X-Shared-Secret is set (length: ${receivedSecret.length})` : "Header X-Shared-Secret is NOT SET or empty",
        // For security, DO NOT log the actual secret values here in production.
        // For local debugging, you might temporarily log:
        // expectedValue: expectedSecret,
        // receivedValue: receivedSecret
      }), { status: 401, headers: { 'Content-Type': 'application/json' } });
    }
    // ... handle /some_protected_path_not_using_mcp_proxy logic ...
    return new Response("Accessed /some_protected_path_not_using_mcp_proxy");
  }
  // --- End Manual Shared Secret Check Example ---

  // Handle requests to /counter/*
  if (url.pathname.startsWith('/counter/')) {
    // ... (counter logic)
    const id = url.pathname.split('/')[2];
    if (!id) return new Response('Counter ID required', { status: 400 });
    const obj = this.getDurableObject(id);
    return obj.fetch(request);
  }

  // Default to MCP calls via ProxyToSelf (which does its own secret check)
  // If calls to /mcp are unauthorized, the issue is with the secret ProxyToSelf is seeing
  // or the secret set in the Cloudflare dashboard for env.SHARED_SECRET.
  return new ProxyToSelf(this).fetch(request);
}
```
**Important for `ProxyToSelf` "Unauthorized" errors:**
1.  **Verify `SHARED_SECRET` in Cloudflare Dashboard**: Go to Workers & Pages > your-worker > Settings > Variables and Secrets. Ensure `SHARED_SECRET` is set to the *exact* value you are sending in the `X-Shared-Secret` header.
2.  **Redeploy**: After setting/changing environment variables in the dashboard, you *must* redeploy your Worker for the changes to take effect.
3.  **Header Name**: Ensure your client is sending `X-Shared-Secret` (case-sensitive).
4.  **`ProxyToSelf` Logic**: The `workers-mcp` library's `ProxyToSelf` handles the secret check. The debugging code shown above is for *manual* checks on other paths. If `/mcp` fails, it implies `this.env.SHARED_SECRET` (as seen by `ProxyToSelf`) doesn't match the header.

## Testing Commands

### Test Durable Object Counter

1.  **Get current count for ID "test1"**:
    ```bash
    curl https://poc-mcp-server.your-user.workers.dev/counter/test1
    ```
    Expected: `{"count":0}` (or current count if already incremented)

2.  **Increment count for ID "test1"**:
    ```bash
    curl -X POST https://poc-mcp-server.your-user.workers.dev/counter/test1
    ```
    Expected: `{"count":1}` (or N+1)

3.  **Get count again for ID "test1"**:
    ```bash
    curl https://poc-mcp-server.your-user.workers.dev/counter/test1
    ```
    Expected: `{"count":1}` (or the new count)

### Test MCP `sayHello` Method

*(Replace `4bde...c77` with your actual shared secret if it changes)*

1.  **Call `sayHello` (without counter ID, assuming original simpler version):**
    ```bash
    curl -X POST https://poc-mcp-server.your-user.workers.dev/mcp \
    -H "Content-Type: application/json" \
    -H "X-Shared-Secret: [your-shared-key-on-devs-vars]" \
    -d '{"method":"sayHello","args":["Fernando"]}'
    ```
    Expected: `Hello from an MCP Worker, Fernando!`

2.  **Call `sayHello` (with counter ID, assuming enhanced version):**
    ```bash
    curl -X POST https://poc-mcp-server.your-user.workers.dev/mcp \
    -H "Content-Type: application/json" \
    -H "X-Shared-Secret: [your-shared-key-on-devs-vars]" \
    -d '{"method":"sayHello","args":["Fernando", "myCounterInstance"]}'
    ```
    Expected: `Hello from an MCP Worker, Fernando! The counter value for ID 'myCounterInstance' is X.`
    *(First time calling with "myCounterInstance" will likely show count 0, then increment if you also POST to `/counter/myCounterInstance`)* 