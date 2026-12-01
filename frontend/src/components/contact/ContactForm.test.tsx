import { createHash, webcrypto } from 'node:crypto';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContactForm } from './ContactForm';

async function fillValidForm(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Name'), 'Ada Lovelace');
  await user.type(screen.getByLabelText('Email'), 'ada@example.com');
  await user.type(screen.getByLabelText('Message'), 'Hello there, this is a test message.');
}

describe('ContactForm', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('shows validation errors and does not submit an invalid form', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    const user = userEvent.setup();
    render(<ContactForm />);

    await user.click(screen.getByRole('button', { name: 'Send message' }));

    expect(await screen.findByText('Please enter your name')).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveAttribute('aria-invalid', 'true');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('posts a valid development form without Web Crypto', async () => {
    vi.stubEnv('PROD', false);
    vi.spyOn(window, 'crypto', 'get').mockReturnValue({} as Crypto);
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ ok: true, id: 'abc' }), { status: 200 }));
    const user = userEvent.setup();
    render(<ContactForm />);

    await fillValidForm(user);
    await user.click(screen.getByRole('button', { name: 'Send message' }));

    expect(await screen.findByRole('status')).toHaveTextContent('Thanks for reaching out!');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/contact');
    expect(new Headers(init!.headers).get('x-amz-content-sha256')).toBeNull();
    expect(JSON.parse(init!.body as string)).toMatchObject({
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      website: '',
    });
  });

  it('shows a friendly message when rate limited', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 429 }));
    const user = userEvent.setup();
    render(<ContactForm />);

    await fillValidForm(user);
    await user.click(screen.getByRole('button', { name: 'Send message' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Too many requests');
  });

  it('hashes the exact UTF-8 JSON body in production', async () => {
    vi.stubEnv('PROD', true);
    vi.spyOn(window, 'crypto', 'get').mockReturnValue(webcrypto as Crypto);
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json({ ok: true, id: 'abc' }));
    const user = userEvent.setup();
    render(<ContactForm />);
    await fillValidForm(user);
    await user.type(screen.getByLabelText('Message'), '{Enter}Bonjour, café 東京 🌸');
    await user.click(screen.getByRole('button', { name: 'Send message' }));

    expect(await screen.findByRole('status')).toHaveTextContent('Thanks for reaching out!');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0];
    const body = init!.body as string;
    expect(JSON.parse(body).message).toBe(
      'Hello there, this is a test message.\nBonjour, café 東京 🌸',
    );
    expect(new Headers(init!.headers).get('x-amz-content-sha256')).toBe(
      createHash('sha256').update(body, 'utf8').digest('hex'),
    );
  });

  it('sends no request when the production digest fails', async () => {
    vi.stubEnv('PROD', true);
    const digest = vi.fn().mockRejectedValue(new Error('Secure hash unavailable'));
    vi.spyOn(window, 'crypto', 'get').mockReturnValue({ subtle: { digest } } as unknown as Crypto);
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    const user = userEvent.setup();
    render(<ContactForm />);
    await fillValidForm(user);
    await user.click(screen.getByRole('button', { name: 'Send message' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Secure hash unavailable');
    expect(digest).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
