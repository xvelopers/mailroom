<?php
declare(strict_types=1);
require __DIR__ . '/../sdk/php/Campaigns.php';
use Mailroom\Campaigns;

function check(bool $ok): void {
    if (!$ok) throw new Exception('PHP request did not match the campaign contract.');
}
$calls = [];
$status = 200;
$client = new Campaigns('https://mail.example.test/v1/', 'test-key', 'example',
    function ($method, $url, $headers, $body) use (&$calls, &$status) {
        check(in_array('Authorization: Bearer test-key', $headers, true));
        check(in_array('X-Mailroom-Product: example', $headers, true));
        check(str_starts_with($url, 'https://mail.example.test/v1/'));
        $calls[] = [$method, parse_url($url, PHP_URL_PATH), $body, $headers];
        return [$status, $status === 200 ? '{"id":"cmp_one"}' : '{"error":{"message":"Wrong project"}}'];
    });
$client->segments();
$client->list();
$draft = $client->create(['name'=>'Weekly','template'=>'weekly','audience'=>['source'=>'contacts']], 'weekly-1');
$client->get($draft['id']);
$client->recipients('cmp_one');
$client->schedule('cmp_one', true, 2000000000000);
$client->cancel('cmp_one');
check(array_column($calls, 1) === ['/v1/segments','/v1/campaigns','/v1/campaigns','/v1/campaigns/cmp_one',
    '/v1/campaigns/cmp_one/recipients','/v1/campaigns/cmp_one/schedule','/v1/campaigns/cmp_one/cancel']);
check(in_array('Idempotency-Key: weekly-1', $calls[2][3], true));
check($calls[5][2] === '{"confirm":true,"scheduled_at":2000000000000}');
check($calls[6][2] === '{}');
try { $client->schedule('cmp_one', false); check(false); } catch (InvalidArgumentException $expected) {}
try { new Campaigns('http://other.test','key','example'); check(false); } catch (InvalidArgumentException $expected) {}
$status = 403;
try { $client->list(); check(false); } catch (RuntimeException $error) { check($error->getCode() === 403); }
echo 'Passed PHP SDK requests and error handling.';
