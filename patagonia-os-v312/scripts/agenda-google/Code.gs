/**
 * Agenda de demos (Google Calendar) -> embudo de interesados de Patagonia.
 *
 * Va pegado en un proyecto de Apps Script (script.google.com) de la MISMA cuenta de Google que tiene la página
 * de reservas "Demo de Patagonia System". Usa el servicio avanzado "Calendar" (appsscript.json).
 *
 * Cada 5 minutos (activador de tiempo que crea instalar()) lee los eventos del calendario cambiados desde la
 * última vez, se queda con las reservas de la demo y las manda a register_demo_booking() (migración 276).
 *
 * Propiedades del script (Configuración del proyecto > Propiedades del script):
 *   SUPABASE_URL   https://<ref>.supabase.co
 *   SUPABASE_ANON  la clave anónima (la misma que usa la web)
 *   DEMO_TOKEN     select token from demo_booking_settings;
 */

var TITULO_AGENDA = 'Demo de Patagonia System';

// Preguntas del formulario de reserva, tal cual están en Google.
var PREGUNTAS = {
  phone: ['Número de teléfono', 'Teléfono', 'Phone number'],
  business: ['Nombre del negocio'],
  city: ['Localidad / zona'],
  branches: ['¿Cuántos locales tenés?'],
  scale: ['¿Qué balanza usás? (marca y modelo)'],
  current_system: ['¿Qué sistema o programa usás hoy?'],
};

function instalar() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'sincronizar') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('sincronizar').timeBased().everyMinutes(5).create();
  sincronizar();
}

function sincronizar() {
  var props = PropertiesService.getScriptProperties();
  var url = props.getProperty('SUPABASE_URL');
  var anon = props.getProperty('SUPABASE_ANON');
  var token = props.getProperty('DEMO_TOKEN');
  if (!url || !anon || !token) throw new Error('Faltan SUPABASE_URL, SUPABASE_ANON o DEMO_TOKEN en las propiedades');

  var desde = props.getProperty('DESDE') || new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
  var ahora = new Date().toISOString();
  var conocidas = JSON.parse(props.getProperty('CONOCIDAS') || '{}');

  var pageToken = null;
  do {
    var res = listarEventos({
      updatedMin: desde,
      showDeleted: true,
      singleEvents: true,
      maxResults: 250,
      pageToken: pageToken,
    });
    (res.items || []).forEach(function (ev) {
      var reserva = leerReserva(ev, conocidas);
      if (!reserva) return;
      var resultado = enviar(url, anon, token, reserva);
      if (reserva.status === 'cancelled') delete conocidas[ev.id];
      else conocidas[ev.id] = 1;
      console.log(ev.id + ' -> ' + resultado);
    });
    pageToken = res.nextPageToken;
  } while (pageToken);

  props.setProperty('DESDE', ahora);
  props.setProperty('CONOCIDAS', JSON.stringify(conocidas));
}

// Reserva = evento común con el título de la agenda y alguien de afuera invitado. Los bloques de disponibilidad
// de la propia agenda no tienen invitados.
function esReserva(ev) {
  if (ev.eventType && ev.eventType !== 'default') return false;
  var texto = (ev.summary || '') + '\n' + (ev.description || '');
  var deAfuera = (ev.attendees || []).some(function (a) { return !a.self && !a.organizer && a.email; });
  return deAfuera && texto.indexOf(TITULO_AGENDA) >= 0;
}

function leerReserva(ev, conocidas) {
  if (ev.status === 'cancelled') {
    // Las borradas llegan casi vacías: solo se avisan las reservas que ya se mandaron.
    return conocidas[ev.id] ? { event_id: ev.id, status: 'cancelled' } : null;
  }
  if (!esReserva(ev) || !ev.start || !ev.start.dateTime) return null;

  var invitado = (ev.attendees || []).filter(function (a) {
    return !a.self && !a.organizer && a.email;
  })[0] || {};
  var desc = limpiar(ev.description || '');
  var r = {
    event_id: ev.id,
    status: 'confirmed',
    start: ev.start.dateTime,
    name: invitado.displayName || '',
    email: invitado.email || '',
    meet_link: ev.hangoutLink || '',
  };
  Object.keys(PREGUNTAS).forEach(function (k) {
    r[k] = respuesta(desc, PREGUNTAS[k]);
  });
  if (!r.phone) {
    var m = desc.match(/\+?\d[\d\s\-().]{7,}\d/);
    r.phone = m ? m[0] : '';
  }
  if (!r.name) {
    var lineas = desc.split('\n').map(function (l) { return l.trim(); });
    var i = lineas.indexOf('Reservado por');
    if (i >= 0 && lineas[i + 1]) r.name = lineas[i + 1];
  }
  return r;
}

// La descripción viene en HTML: se pasa a texto con un renglón por línea.
function limpiar(html) {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|b|strong)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function normalizar(s) {
  return s.replace(/[*:]/g, '').trim().toLowerCase();
}

// Busca la pregunta y devuelve el primer renglón no vacío que le sigue.
function respuesta(desc, etiquetas) {
  var lineas = desc.split('\n');
  var buscadas = etiquetas.map(normalizar);
  for (var i = 0; i < lineas.length; i++) {
    if (buscadas.indexOf(normalizar(lineas[i])) >= 0) {
      for (var j = i + 1; j < lineas.length; j++) {
        var v = lineas[j].trim();
        if (v) return v;
      }
    }
  }
  return '';
}

// Servicio avanzado "Calendar" (activado en appsscript.json).
function listarEventos(params) {
  return Calendar.Events.list('primary', params);
}

function enviar(url, anon, token, reserva) {
  var resp = UrlFetchApp.fetch(url + '/rest/v1/rpc/register_demo_booking', {
    method: 'post',
    contentType: 'application/json',
    headers: { apikey: anon, Authorization: 'Bearer ' + anon },
    payload: JSON.stringify({ p_token: token, p_booking: reserva }),
    muteHttpExceptions: true,
  });
  if (resp.getResponseCode() >= 300) throw new Error('Supabase ' + resp.getResponseCode() + ': ' + resp.getContentText());
  return resp.getContentText();
}
