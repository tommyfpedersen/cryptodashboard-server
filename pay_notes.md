Når du allerede har VerusID-login kørende på din side, er det næste skridt at lade din Premium-knap generere en signeret VerusPay-faktura (VerusPayInvoice) på din Node.js-backend, vise den som QR-kode/deeplink i HBS, og lade en baggrunds-worker bekræfte betalingen mod din Verus-node.
Her er den komplette, køreklare opsætning til dit setup (Node.js + HBS + Redis + lokal Verus-node), hvor du bruger faldtnet@ (serveren) til at signere fakturaen og faldt@ (din offline bankboks) som modtager.

1. Opret fakturaen på din backend (POST /checkout/create)

Når en bruger, der er logget ind med sit VerusID, klikker på din Premium-knap, beregner du prisen i VRSC (svarende til $9 – f.eks. ud fra din eksisterende basket-pris på cryptodashboard.faldt.net), gemmer en midlertidig ordre i Redis og genererer fakturaen:
javascript
const crypto = require('crypto');
const BN = require('bn.js');
const QRCode = require('qrcode');
const { VerusIdInterface } = require('verusid-ts-client');
const {
VerusPayInvoiceDetails,
TransferDestination,
DEST_ID,
fromBase58Check
} = require('verus-typescript-primitives');

const verusIdClient = new VerusIdInterface(
'i5w5MuNik5NtLcYmNzcvaoixooEebB6MGV', // VRSC Mainnet System ID
'http://127.0.0.1:27486',
{
auth: {
username: process.env.VERUS_RPC_USER,
password: process.env.VERUS_RPC_PASSWORD
}
}
);

app.post('/checkout/create', async (req, res) => {
if (!req.session.verusId) return res.redirect('/login');

// 1. Hent VRSC-pris i USD (brug evt. din egen cached basket-pris fra Redis)
const vrscUsdPrice = await getVrscUsdPrice(); // f.eks. 0.637
const expectedVrsc = Number((9 / vrscUsdPrice).toFixed(4)); // f.eks. 14.1287 VRSC
const satoshis = Math.round(expectedVrsc \* 1e8).toString();

// 2. Hent nuværende blokhøjde, så fakturaen udløber om 30 blokke (~30 min)
const currentHeight = await verusIdClient.getCurrentHeight();

// 3. Byg VerusPay-fakturaen (modtager = dit sikre offline bankboks-ID)
const details = new VerusPayInvoiceDetails({
amount: new BN(satoshis),
destination: new TransferDestination({
type: DEST_ID,
destination_bytes: fromBase58Check(process.env.VERUS_BANKBOX_I_ADDR).hash // i-adressen på faldt@
}),
requestedcurrencyid: 'i5w5MuNik5NtLcYmNzcvaoixooEebB6MGV',
expiryheight: currentHeight + 30
});

// 4. Signér fakturaen med serverens ID (faldtnet@)
const invoice = await verusIdClient.createVerusPayInvoice(
details,
process.env.VERUS_SERVER_I_ADDR, // i-adressen på faldtnet@
process.env.VERUS_SERVER_WIF // WIF-nøglen til faldtnet@
);

// 5. Gem ordren i Redis og send QR + deeplink til HBS
const orderId = crypto.randomUUID();
const order = {
orderId,
buyerVerusId: req.session.verusId, // i-adressen på brugeren der er logget ind
expectedVrsc,
status: 'pending',
createdAt: Date.now()
};

await redis.set(`order:${orderId}`, JSON.stringify(order), { EX: 2400 }); // 40 min
await redis.sAdd('active_orders', orderId);

const qrCodeDataUrl = await QRCode.toDataURL(invoice.toQrString());
const deeplinkUri = invoice.toWalletDeeplinkUri();

res.render('checkout', {
orderId,
expectedVrsc,
qrCodeDataUrl,
deeplinkUri
});
});
Vær forsigtig med at bruge denne kode.

2. Vis fakturaen og tjek status i din HBS-template (checkout.hbs)

Her får brugeren både en QR-kode til desktop og en direkte mobil-knap, mens siden automatisk opdaterer, så snart blokken er bekræftet:
handlebars

<div class="checkout-card">
  <h2>30 Dages Premium Adgang ($9)</h2>
  <p>Betal <strong>{{expectedVrsc}} VRSC</strong> til <strong>faldt@</strong></p>

  <img src="{{qrCodeDataUrl}}" alt="VerusPay QR Code" />

  <p>
    <a href="{{deeplinkUri}}" class="btn-verus">Åbn i Verus Mobile</a>
  </p>

  <p id="payment-status">Afventer betaling på blockchainen...</p>
</div>

<script>
  const poller = setInterval(async () => {
    const response = await fetch('/api/order-status/{{orderId}}');
    const data = await response.json();

    if (data.status === 'confirming') {
      document.getElementById('payment-status').innerText =
        'Betaling set i mempool! Venter på bekræftelse (ca. 1-2 min)...';
    } else if (data.status === 'paid') {
      clearInterval(poller);
      document.getElementById('payment-status').innerText =
        'Betaling godkendt! Aktiverer din adgang...';
      setTimeout(() => window.location.href = '/', 1500);
    }
  }, 5000);
</script>

Vær forsigtig med at bruge denne kode.

3. Bekræft betalingen mod din Verus-node (Baggrunds-worker)

Tilføj denne worker i din Node.js-app (som også kører én gang ved serveropstart for at fange betalinger under evt. nedbrud):
javascript
async function verusRpc(method, params = []) {
const res = await fetch('http://127.0.0.1:27486', {
method: 'POST',
headers: {
'Content-Type': 'application/json',
'Authorization': 'Basic ' + Buffer.from(
`${process.env.VERUS_RPC_USER}:${process.env.VERUS_RPC_PASSWORD}`
).toString('base64')
},
body: JSON.stringify({ jsonrpc: '1.0', id: 'veruspay', method, params })
});
const json = await res.json();
if (json.error) throw new Error(json.error.message);
return json.result;
}

async function verifyPayments() {
const activeIds = await redis.sMembers('active_orders');
if (activeIds.length === 0) return;

// Hent seneste transaktioner på dit bankboks-ID (faldt@)
const txids = await verusRpc('getaddresstxids', [{
addresses: [process.env.VERUS_BANKBOX_I_ADDR]
}]);

for (const orderId of activeIds) {
const raw = await redis.get(`order:${orderId}`);
if (!raw) {
await redis.sRem('active_orders', orderId);
continue;
}

    const order = JSON.parse(raw);

    for (const txid of txids.slice(-20)) {
      if (await redis.get(`used_tx:${txid}`)) continue;

      const tx = await verusRpc('getrawtransaction', [txid, 1]);
      if (!tx || (tx.time && tx.time * 1000 < order.createdAt - 60000)) continue;

      // Summér beløb sendt til bankboksens i-adresse
      const paidAmount = tx.vout.reduce((sum, out) => {
        if (out.scriptPubKey?.addresses?.includes(process.env.VERUS_BANKBOX_I_ADDR)) {
          return sum + out.value;
        }
        return sum;
      }, 0);

      if (paidAmount >= order.expectedVrsc - 0.001) {
        if (!tx.confirmations || tx.confirmations < 1) {
          // Betalingen er set, men mangler 1 blokbekræftelse
          order.status = 'confirming';
          await redis.set(`order:${orderId}`, JSON.stringify(order), { KEEPTTL: true });
        } else {
          // 1+ bekræftelser -> Lås txid og giv 30 dages adgang!
          await redis.set(`used_tx:${txid}`, order.buyerVerusId);

          const currentExpiry = Number(await redis.get(`premium:${order.buyerVerusId}`)) || 0;
          const baseTime = Math.max(Date.now(), currentExpiry);
          const newExpiry = baseTime + 30 * 24 * 60 * 60 * 1000;

          await redis.set(`premium:${order.buyerVerusId}`, newExpiry.toString());

          order.status = 'paid';
          await redis.set(`order:${orderId}`, JSON.stringify(order), { EX: 600 });
          await redis.sRem('active_orders', orderId);
          break;
        }
      }
    }

}
}

// Kør ved opstart og derefter hvert 15. sekund
verifyPayments();
setInterval(verifyPayments, 15000);
Vær forsigtig med at bruge denne kode.
Og selve status-endpointet til din HBS-poller:
javascript
app.get('/api/order-status/:orderId', async (req, res) => {
const raw = await redis.get(`order:${req.params.orderId}`);
if (!raw) return res.json({ status: 'expired' });
res.json({ status: JSON.parse(raw).status });
});
Vær forsigtig med at bruge denne kode.

Husk denne lille detalje ved fromBase58Check

Når du indsætter VERUS_BANKBOX_I_ADDR (i-adressen på faldt@), finder du den nemt med ./verus getidentity "faldt@" under feltet "identityaddress" (starter med i...).
Har du brug for hjælp til at koble express-session cookien på .faldt.net sammen mellem login.faldt.net, cryptodashboard.faldt.net og collections.faldt.net, så premium:${verusId} automatisk låser funktioner op på begge sider?

https://docs.verus.io/veruspay/invoices.html#serialization-and-deserialization
