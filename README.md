# Mis finanzas · avisos

Manda las notificaciones de [Mis finanzas](https://my-finance-principalproject.netlify.app) aunque la app esté cerrada.

- GitHub Actions corre `avisos.mjs` cada 5 minutos (`.github/workflows/avisos.yml`).
- La app guarda en Firestore la lista de avisos de los próximos 60 días de cada persona y de cada
  espacio compartido (`items/pushq`) y los dispositivos donde se activaron los avisos (`items/push_*`).
- El programa manda, con Firebase Cloud Messaging, los avisos que tocan desde la corrida anterior.
- Necesita el secreto `FIREBASE_SERVICE_ACCOUNT` (Settings → Secrets and variables → Actions) con
  el JSON de la cuenta de servicio de Firebase. Este repositorio no guarda datos ni claves.
