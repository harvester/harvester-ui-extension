import { quietSubscribeSockets } from '@/cypress/support/quiet-sockets';

const subscribe = () => {
  const page = {
    WebSocket:     class {},
    setTimeout:    (...args) => setTimeout(...args),
    setInterval:   (...args) => setInterval(...args),
    clearTimeout:  (...args) => clearTimeout(...args),
    clearInterval: (...args) => clearInterval(...args),
  };

  jest.useFakeTimers();
  quietSubscribeSockets(page);

  return Object.assign(new page.WebSocket('wss://127.0.0.1:8005/v1/subscribe'), {
    onopen: jest.fn(), onmessage: jest.fn(), onclose: jest.fn()
  });
};

describe('quietSubscribeSockets', () => {
  it('opens, and pings every 10 seconds', () => {
    const socket = subscribe();

    jest.advanceTimersByTime(20001);

    expect(socket.onopen).toHaveBeenCalledTimes(1);
    expect(socket.onmessage.mock.calls.map(([event]) => JSON.parse(event.data).name)).toStrictEqual(['ping', 'ping']);
  });

  it('closes after close() has returned, as the shell sets its own state in between', () => {
    const socket = subscribe();

    jest.advanceTimersByTime(1);
    socket.close();

    expect(socket.readyState).toBe(2);
    expect(socket.onclose).not.toHaveBeenCalled();

    jest.advanceTimersByTime(60000);

    expect(socket.readyState).toBe(3);
    expect(socket.onclose).toHaveBeenCalledTimes(1);
    expect(socket.onmessage).not.toHaveBeenCalled();
  });

  it('never opens when it is closed first', () => {
    const socket = subscribe();

    socket.close();
    jest.advanceTimersByTime(60000);

    expect(socket.readyState).toBe(3);
    expect(socket.onopen).not.toHaveBeenCalled();
    expect(socket.onmessage).not.toHaveBeenCalled();
  });
});
