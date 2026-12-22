import { apiRequestsInFlight, trackApiRequests } from '@/cypress/support/recorded';

// Ends when the test says so
class FakeRequest extends EventTarget {
  open() {}

  send() {
    this.dispatchEvent(new Event('loadstart'));
  }

  end(event) {
    this.dispatchEvent(new Event(event));
    this.dispatchEvent(new Event('loadend'));
  }
}

const trackedPage = (fetch) => {
  const page = {
    XMLHttpRequest: class extends FakeRequest {}, Request: class {}, fetch
  };

  trackApiRequests(page);

  return page;
};

const send = (page, url) => {
  const request = new page.XMLHttpRequest();

  request.open('GET', url);
  request.send();

  return request;
};

describe('trackApiRequests', () => {
  it.each(['load', 'error', 'abort', 'timeout'])('stops counting a request that ends with %s', (event) => {
    const page = trackedPage();
    const request = send(page, '/v1/things');

    expect(apiRequestsInFlight(page)).toBe(1);
    request.end(event);
    expect(apiRequestsInFlight(page)).toBe(0);
  });

  it.each([
    ['answered', () => Promise.resolve()],
    ['failed', () => Promise.reject(new Error('aborted'))],
  ])('stops counting a fetch that %s', async(_, fetch) => {
    const page = trackedPage(fetch);
    const done = page.fetch('/k8s/clusters/local/v1/things').catch(() => {});

    expect(apiRequestsInFlight(page)).toBe(1);
    await done;
    expect(apiRequestsInFlight(page)).toBe(0);
  });

  it('counts API requests only', () => {
    const page = trackedPage();

    send(page, '/js/app.js');

    expect(apiRequestsInFlight(page)).toBe(0);
  });
});
