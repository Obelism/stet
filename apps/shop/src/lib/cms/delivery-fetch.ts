type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/**
 * The client reads a 404 as "no such page". One that is not the delivery API's,
 * whose own are plain JSON, has to fail instead, or it is cached as that.
 */
export const deliveryOnly =
  (fetch: Fetch): Fetch =>
  async (input, init) => {
    const response = await fetch(input, init);
    const type = response.headers.get("Content-Type");
    if (response.status === 404 && !type?.startsWith("application/json")) {
      throw new Error(`Not the Content delivery API: 404 ${type}`);
    }
    return response;
  };
