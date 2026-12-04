# Sentry fixtures: UNVERIFIED

Written by hand from docs.sentry.io/api. **No Sentry account or token was available**, so none of these answers was read from a live Sentry: the field names,
the string counts, the `firstRelease` object, the sessions `intervals`/`groups` shape and the pagination are what the documentation says. A real call may differ.
They exist so the Sentry adapter has tests; they prove the adapter reads the documented shape, not that Sentry sends it.
