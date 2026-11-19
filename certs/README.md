# Database certificates

`prod-ca-2021.crt` is Supabase's public root certificate. It is the same for every Supabase
project and isn't a secret. The API image trusts it (`NODE_EXTRA_CA_CERTS` in the Dockerfile), so
the app can check it is really talking to Supabase.

To get it: Supabase Dashboard → Project Settings → Database → **SSL Configuration** →
**Download certificate**. Save it here as `prod-ca-2021.crt`.
