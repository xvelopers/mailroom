<?php
declare(strict_types=1);

namespace Mailroom;

use Closure;
use InvalidArgumentException;
use RuntimeException;

final class Campaigns
{
    private readonly string $base;

    /** Optional transport receives method, URL, header lines and JSON and returns [HTTP status, response body]. */
    public function __construct(
        string $origin,
        private readonly string $apiKey,
        private readonly string $project,
        private readonly ?Closure $transport = null,
    ) {
        $url = parse_url($origin);
        $local = in_array($url['host'] ?? '', ['localhost','127.0.0.1','[::1]'], true);
        if (!is_array($url) || empty($url['host']) || !filter_var($origin, FILTER_VALIDATE_URL) ||
            array_intersect(['pass','user','fragment','query'], array_keys($url)) ||
            !in_array($url['path'] ?? '', ['', '/', '/v1', '/v1/'], true) ||
            (($url['scheme'] ?? '') !== 'https' && !($local && $url['scheme'] === 'http'))) {
            throw new InvalidArgumentException('Use an HTTPS origin or a local development URL.');
        }
        if (!preg_match('/^[!-~]+$/D', $apiKey) || !preg_match('/^[a-z0-9][a-z0-9._-]{0,99}$/D', $project)) {
            throw new InvalidArgumentException('Invalid API key or project slug.');
        }
        $this->base = preg_replace('~(/v1)?/?$~D', '', $origin) . '/v1';
    }

    private function path(string $id): string
    {
        if (!preg_match('/^cmp_[a-z0-9]+$/D', $id)) throw new InvalidArgumentException('Invalid campaign ID.');
        return '/campaigns/' . $id;
    }

    private function request(string $method, string $path, ?array $payload = null, ?string $key = null): array
    {
        $headers = ['Authorization: Bearer ' . $this->apiKey, 'X-Mailroom-Product: ' . $this->project, 'Accept: application/json'];
        if ($key !== null) {
            if (!preg_match('/^[!-~]{1,255}$/D', $key) || str_contains($key, ',')) throw new InvalidArgumentException('Invalid Idempotency-Key.');
            $headers[] = 'Idempotency-Key: ' . $key;
        }
        $body = $payload === null ? null : json_encode((object)$payload, JSON_THROW_ON_ERROR);
        if ($body !== null) $headers[] = 'Content-Type: application/json';
        $url = $this->base . $path;
        if ($this->transport) {
            [$status, $raw] = ($this->transport)($method, $url, $headers, $body);
        } else {
            $ch = curl_init($url);
            curl_setopt_array($ch, [
                CURLOPT_CUSTOMREQUEST => $method, CURLOPT_HTTPHEADER => $headers,
                CURLOPT_RETURNTRANSFER => true, CURLOPT_FOLLOWLOCATION => false,
                CURLOPT_CONNECTTIMEOUT => 10, CURLOPT_TIMEOUT => 45,
            ]);
            if ($body !== null) curl_setopt($ch, CURLOPT_POSTFIELDS, $body);
            $raw = curl_exec($ch);
            if ($raw === false) throw new RuntimeException('Mailroom connection failed. Check the request outcome before retrying.');
            $status = curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        }
        $data = json_decode($raw, true);
        if ($status < 200 || $status >= 300) {
            throw new RuntimeException($data['error']['message'] ?? 'Mailroom request failed.', $status);
        }
        if (!is_array($data) || !str_starts_with(ltrim($raw), '{')) throw new RuntimeException('Invalid Mailroom response.');
        return $data;
    }

    public function segments(): array { return $this->request('GET', '/segments'); }
    public function list(int $page = 0): array { return $this->request('GET', '/campaigns?page=' . $page); }
    public function create(array $draft, ?string $idempotencyKey = null): array
    {
        return $this->request('POST', '/campaigns', $draft, $idempotencyKey);
    }
    public function get(string $id): array { return $this->request('GET', $this->path($id)); }
    public function recipients(string $id, int $page = 0, string $view = 'all'): array
    {
        return $this->request('GET', $this->path($id) . '/recipients?' . http_build_query(['page' => $page, 'view' => $view]));
    }
    public function schedule(string $id, bool $confirm, ?int $scheduledAt = null): array
    {
        if (!$confirm) throw new InvalidArgumentException('Confirm live delivery after reviewing the draft.');
        $data = ['confirm' => true];
        if ($scheduledAt !== null) $data['scheduled_at'] = $scheduledAt;
        return $this->request('POST', $this->path($id) . '/schedule', $data);
    }
    public function cancel(string $id): array { return $this->request('POST', $this->path($id) . '/cancel', []); }
}
