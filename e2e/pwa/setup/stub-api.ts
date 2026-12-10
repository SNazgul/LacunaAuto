import { createServer } from "node:http";

const listing = {
  id: 1,
  make: "PwaFixture",
  model: "Release",
  trimOrVariant: null,
  year: 2020,
  price: 40_000,
  originalCurrencyCode: "USD",
  mileage: 20_000,
  fuelType: "Petrol",
  transmission: "Manual",
  bodyType: "SUV",
  location: "Stub City",
  isNew: true,
  imageUrl: "/images/vehicles/audi-q5.svg",
};

export async function startStubApi(host: string, port: number) {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    const target = request.url ?? "/";
    requests.push(target);
    const url = new URL(target, `http://${host}:${port}/`);
    if (request.method !== "GET" || url.pathname !== "/api/listings/page") {
      response.writeHead(404).end();
      return;
    }

    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      items: [listing],
      page: 1,
      pageSize: 8,
      totalCount: 1,
      totalPages: 1,
    }));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  return {
    requests,
    close: () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}
