import { ImageIcon } from 'lucide-react';
import type { Product } from '../env';
import type { SenderLogo, senderLogoRecords } from '../services/senderLogos';
import { projectPath } from './shell';
import { Badge } from './ui/badge';
import { Button, buttonVariants } from './ui/button';
import { Card, CardTitle } from './ui/card';
import { Field, FieldLabel } from './ui/field';
import { Input } from './ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table';

type SenderLogoSettingsProps = {
  product: Product;
  logo: SenderLogo | null;
  records: ReturnType<typeof senderLogoRecords>;
  dnsStatus?: string[];
  cloudflare: boolean;
};

export function SenderLogoSettings({ product, logo, records, dnsStatus, cloudflare }: SenderLogoSettingsProps) {
  const action = `${projectPath(product.slug)}/sender-logo`;
  const settings = projectPath(product.slug, 'settings');
  return (
    <Card id="sender-logo" className="space-y-4 scroll-mt-16">
      <header className="flex items-start gap-3">
        {logo?.logo_url ? (
          <img src={logo.logo_url} alt="Saved sender logo" width={44} height={44} referrerPolicy="no-referrer" className="size-11 shrink-0 rounded-lg border object-contain" />
        ) : (
          <span className="grid size-11 shrink-0 place-items-center rounded-lg border text-muted-foreground"><ImageIcon aria-hidden="true" className="size-5" /></span>
        )}
        <div>
          <CardTitle className="mb-1">Sender logo</CardTitle>
          <p className="text-xs text-muted-foreground">Show your logo beside messages in inboxes that support BIMI.</p>
        </div>
      </header>
      <form method="post" action={action} encType="multipart/form-data" className="space-y-3">
        <Field>
          <FieldLabel htmlFor="sender-logo-file" help="Mailroom hosts each uploaded logo at a public address. Earlier uploads stay available so existing DNS records keep working.">Upload logo</FieldLabel>
          <Input id="sender-logo-file" name="logo_file" type="file" accept=".svg,image/svg+xml" aria-describedby="sender-logo-file-hint" />
          <p id="sender-logo-file-hint" className="text-xs text-muted-foreground">Choose a static BIMI SVG Tiny P/S file up to 32 KB. Saving a file replaces the Logo URL with its hosted URL.</p>
        </Field>
        <Field>
          <FieldLabel htmlFor="sender-logo-url" help="Use a stable link to the SVG file itself. Mail providers need to download the image without signing in.">Logo URL</FieldLabel>
          <Input id="sender-logo-url" name="logo_url" type="url" defaultValue={logo?.logo_url ?? ''} placeholder="https://assets.example.com/logo.svg" aria-describedby="sender-logo-hint" />
          <p id="sender-logo-hint" className="text-xs text-muted-foreground">You can also enter a public HTTPS URL. If you add a certificate, use the same SVG it certifies.</p>
        </Field>
        <Field>
          <FieldLabel htmlFor="sender-logo-certificate" help="A mark certificate connects your brand to its verified logo. If you have one, link to its public PEM file. Never upload a private key.">Certificate URL</FieldLabel>
          <Input id="sender-logo-certificate" name="certificate_url" type="url" defaultValue={logo?.certificate_url ?? ''} placeholder="https://assets.example.com/mark.pem" aria-describedby="sender-logo-gmail" />
          <p id="sender-logo-gmail" className="text-xs text-muted-foreground">
            Gmail requires a public VMC or CMC certificate (PEM) and an enforcing DMARC policy.{' '}
            <a href="https://knowledge.workspace.google.com/admin/security/set-up-bimi" target="_blank" rel="noreferrer">Gmail setup guide</a>
          </p>
        </Field>
        <Button type="submit">Save sender logo</Button>
      </form>
      {records.length > 0 && (
        <section className="space-y-2 border-t pt-4">
          <h3 className="mb-0">BIMI TXT records</h3>
          <p className="text-xs text-muted-foreground">Publish these values for your sending domains. Edit any existing BIMI records in your DNS provider.</p>
          <Table aria-label="BIMI TXT records">
            <TableHeader>
              <TableRow><TableHead scope="col">Name</TableHead><TableHead scope="col">Value</TableHead>{dnsStatus && <TableHead scope="col">Public DNS</TableHead>}</TableRow>
            </TableHeader>
            <TableBody>
              {records.map(({ domain, record }, index) => (
                <TableRow key={domain}>
                  <TableCell className="min-w-36 whitespace-normal">
                    <code id={`bimi-name-${index}`} className="block wrap-anywhere">{record.name}</code>
                    <Button type="button" size="xs" variant="ghost" data-copy={`bimi-name-${index}`} aria-label={`Copy record name for ${domain}`}>Copy</Button>
                  </TableCell>
                  <TableCell className="min-w-36 whitespace-normal">
                    <code id={`bimi-value-${index}`} className="block wrap-anywhere">{record.value}</code>
                    <Button type="button" size="xs" variant="ghost" data-copy={`bimi-value-${index}`} aria-label={`Copy record value for ${domain}`}>Copy</Button>
                  </TableCell>
                  {dnsStatus && (
                    <TableCell className="min-w-32">
                      <Badge className="whitespace-normal">{dnsStatus[index]}</Badge>
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="flex flex-wrap items-center gap-2">
            {cloudflare && (
              <form method="post" action={`${action}/publish`}>
                <Button type="submit" variant="outline" size="sm">Publish to Cloudflare</Button>
              </form>
            )}
            <a href={`${settings}&bimi=check#sender-logo`} className={buttonVariants({ variant: 'outline', size: 'sm' })}>Check DNS</a>
          </div>
        </section>
      )}
    </Card>
  );
}
