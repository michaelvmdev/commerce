import { type TemplateContent } from './template';

/**
 * Plantillas **de fábrica** (es-PE) de las comunicaciones transaccionales que ya envía el
 * sistema. Se usan mientras la plantilla no tenga una versión activa en la BD; el backoffice crea
 * versiones a partir de ellas. Cada una declara:
 *
 * - `required`: variables que toda versión debe usar (en HTML y en texto). Garantizan que nadie
 *   quite, por ejemplo, la copia de la hoja de la constancia del reclamo o el enlace de la cuenta.
 * - `mandatory`: no se puede desactivar (aviso de servicio u obligación legal).
 * - `sample`: variables de ejemplo para la vista previa.
 */
export interface BuiltinTemplate {
  readonly code: string;
  readonly mandatory: boolean;
  readonly required: readonly string[];
  readonly sample: Readonly<Record<string, unknown>>;
  readonly content: TemplateContent;
}

const page = (body: string) =>
  `<!doctype html><html lang="es-PE"><body style="font-family:Arial,sans-serif;line-height:1.5;color:#111">
${body}
</body></html>`;

const note = (text: string) => `<p style="font-size:12px;color:#555">${text}</p>`;

/** Pie obligatorio de todo correo de marketing (doc 09 §5): por qué lo recibe y baja en un clic. */
const marketingFooterHtml = note(
  'Recibes este correo porque aceptaste recibir novedades de la tienda. <a href="{{preferencesUrl}}">Elige qué recibir</a> · <a href="{{unsubscribeUrl}}">Darme de baja</a>',
);
const marketingFooterText = `
Recibes este correo porque aceptaste recibir novedades de la tienda.
Elige qué recibir: {{preferencesUrl}}
Darme de baja: {{unsubscribeUrl}}`;
const couponHtml = `{{#if couponCode}}<p>Tu código: <strong>{{couponCode}}</strong> — {{couponDescription}}{{#if couponExpiresOn}}, válido hasta el {{couponExpiresOn}}{{/if}}. Es personal y de un solo uso.</p>{{/if}}`;
const couponText = `{{#if couponCode}}
Tu código: {{couponCode}} — {{couponDescription}}{{#if couponExpiresOn}}, válido hasta el {{couponExpiresOn}}{{/if}}. Es personal y de un solo uso.
{{/if}}`;
const marketingSample = {
  firstName: 'Ana',
  storeUrl: 'https://tienda.pe',
  preferencesUrl: 'https://tienda.pe/cuenta/preferencias',
  unsubscribeUrl: 'https://tienda.pe/baja?token=EJEMPLO',
};

const sampleLines = [
  { title: 'Zapatilla Andina', details: 'Talla 42 · Negro', quantity: 1, total: 'S/ 249.90' },
  { title: 'Medias deportivas', details: '', quantity: 3, total: 'S/ 45.00' },
];

export const BUILTIN_TEMPLATES: readonly BuiltinTemplate[] = [
  {
    code: 'email_verification',
    mandatory: true,
    required: ['link'],
    sample: { firstName: 'Ana', link: 'https://tienda.pe/cuenta/verificar-correo?token=EJEMPLO', hours: 24 },
    content: {
      subject: 'Confirma tu correo',
      bodyHtml:
        page(`<p>Hola {{firstName}}, confirma tu correo para proteger tu cuenta y recibir tus pedidos.</p>
<p><a href="{{link}}">Confirmar mi correo</a></p>
<p>El enlace vence en {{hours}} horas. Si no creaste una cuenta, ignora este mensaje.</p>`),
      bodyText: `Hola {{firstName}}, confirma tu correo para proteger tu cuenta y recibir tus pedidos.

{{link}}

El enlace vence en {{hours}} horas. Si no creaste una cuenta, ignora este mensaje.`,
    },
  },
  {
    code: 'password_reset',
    mandatory: true,
    required: ['link'],
    sample: {
      firstName: 'Ana',
      link: 'https://tienda.pe/cuenta/restablecer-contrasena?token=EJEMPLO',
      minutes: 60,
    },
    content: {
      subject: 'Restablece tu contraseña',
      bodyHtml: page(`<p>Hola {{firstName}}, recibimos un pedido para restablecer tu contraseña.</p>
<p><a href="{{link}}">Elegir una nueva contraseña</a></p>
<p>El enlace vence en {{minutes}} minutos y sirve una sola vez. Si no lo pediste, ignora este mensaje: tu contraseña no cambia.</p>`),
      bodyText: `Hola {{firstName}}, recibimos un pedido para restablecer tu contraseña.

{{link}}

El enlace vence en {{minutes}} minutos y sirve una sola vez. Si no lo pediste, ignora este mensaje: tu contraseña no cambia.`,
    },
  },
  {
    code: 'order_confirmation',
    mandatory: true,
    required: ['orderNumber', 'lines', 'total'],
    sample: {
      customerName: 'Ana Quispe',
      orderNumber: '#10458',
      placedAt: '07/01/2027 15:04 (hora de Lima)',
      lines: sampleLines,
      itemsSubtotal: 'S/ 294.90',
      discount: 'S/ 29.49',
      shipping: 'S/ 10.00',
      tax: 'S/ 42.01',
      total: 'S/ 275.41',
      shippingMethod: 'Envío a domicilio',
      estimatedDelivery: 'entre el 09/01/2027 y el 11/01/2027',
      address: 'Ana Quispe\nAv. Arequipa 1234, Dpto. 501\nMiraflores, Lima, Lima',
      invoice: 'Boleta a nombre de Ana Quispe (DNI 12345678)',
      orderUrl: 'https://tienda.pe/cuenta/pedidos/EJEMPLO',
    },
    content: {
      subject: 'Recibimos el pago de tu pedido {{orderNumber}}',
      bodyHtml:
        page(`<p>Hola {{customerName}}, ¡gracias por tu compra! Confirmamos el pago de tu pedido <strong>{{orderNumber}}</strong> del {{placedAt}}.</p>
<table cellpadding="4" style="border-collapse:collapse;width:100%">
{{#each lines}}<tr><td>{{quantity}} × {{title}}{{#if details}}<br><span style="color:#555">{{details}}</span>{{/if}}</td><td align="right">{{total}}</td></tr>
{{/each}}<tr><td>Subtotal</td><td align="right">{{itemsSubtotal}}</td></tr>
{{#if discount}}<tr><td>Descuentos</td><td align="right">-{{discount}}</td></tr>
{{/if}}<tr><td>Envío</td><td align="right">{{shipping}}</td></tr>
<tr><th align="left">Total</th><th align="right">{{total}}</th></tr>
<tr><td colspan="2" style="font-size:12px;color:#555">Incluye IGV: {{tax}}</td></tr>
</table>
<p><strong>{{shippingMethod}}</strong>{{#if estimatedDelivery}}: llega {{estimatedDelivery}}{{/if}}.<br>{{address}}</p>
<p>{{invoice}}. Te enviaremos el comprobante electrónico por correo.</p>
{{#if orderUrl}}<p><a href="{{orderUrl}}">Ver mi pedido</a></p>{{/if}}`),
      bodyText: `Hola {{customerName}}, ¡gracias por tu compra! Confirmamos el pago de tu pedido {{orderNumber}} del {{placedAt}}.

{{#each lines}}{{quantity}} × {{title}}{{#if details}} ({{details}}){{/if}}: {{total}}
{{/each}}
Subtotal: {{itemsSubtotal}}
{{#if discount}}Descuentos: -{{discount}}
{{/if}}Envío: {{shipping}}
Total: {{total}} (incluye IGV: {{tax}})

{{shippingMethod}}{{#if estimatedDelivery}}: llega {{estimatedDelivery}}{{/if}}.
{{address}}

{{invoice}}. Te enviaremos el comprobante electrónico por correo.
{{#if orderUrl}}
Ver mi pedido: {{orderUrl}}{{/if}}`,
    },
  },
  {
    code: 'order_cancelled',
    mandatory: false,
    required: ['orderNumber'],
    sample: {
      customerName: 'Ana Quispe',
      orderNumber: '#10458',
      expired: true,
      reason: null,
      storeUrl: 'https://tienda.pe',
    },
    content: {
      subject: 'Tu pedido {{orderNumber}} fue cancelado',
      bodyHtml:
        page(`<p>Hola {{customerName}}, tu pedido <strong>{{orderNumber}}</strong> fue cancelado{{#if expired}} porque no recibimos el pago a tiempo{{/if}}.</p>
{{#if reason}}<p>Motivo: {{reason}}</p>{{/if}}
<p>No se realizó ningún cobro. Si aún quieres los productos, puedes volver a comprarlos{{#if storeUrl}} en <a href="{{storeUrl}}">nuestra tienda</a>{{/if}}.</p>`),
      bodyText: `Hola {{customerName}}, tu pedido {{orderNumber}} fue cancelado{{#if expired}} porque no recibimos el pago a tiempo{{/if}}.
{{#if reason}}
Motivo: {{reason}}
{{/if}}
No se realizó ningún cobro. Si aún quieres los productos, puedes volver a comprarlos{{#if storeUrl}} en {{storeUrl}}{{/if}}.`,
    },
  },
  {
    code: 'refund_completed',
    mandatory: true,
    required: ['orderNumber', 'amount'],
    sample: {
      customerName: 'Ana Quispe',
      orderNumber: '#10458',
      amount: 'S/ 275.41',
      cancelled: true,
      reason: 'Producto sin stock',
    },
    content: {
      subject: 'Te devolvimos {{amount}} de tu pedido {{orderNumber}}',
      bodyHtml:
        page(`<p>Hola {{customerName}}, devolvimos <strong>{{amount}}</strong> de tu pedido <strong>{{orderNumber}}</strong>{{#if cancelled}}, que quedó cancelado{{/if}}.</p>
{{#if reason}}<p>Motivo: {{reason}}</p>{{/if}}
<p>El dinero vuelve al mismo medio de pago. Según tu banco, puede tardar algunos días hábiles en verse en tu estado de cuenta.</p>`),
      bodyText: `Hola {{customerName}}, devolvimos {{amount}} de tu pedido {{orderNumber}}{{#if cancelled}}, que quedó cancelado{{/if}}.
{{#if reason}}
Motivo: {{reason}}
{{/if}}
El dinero vuelve al mismo medio de pago. Según tu banco, puede tardar algunos días hábiles en verse en tu estado de cuenta.`,
    },
  },
  {
    code: 'shipment_dispatched',
    mandatory: false,
    required: ['orderNumber'],
    sample: {
      customerName: 'Ana Quispe',
      orderNumber: '#10458',
      partial: false,
      items: [
        { title: 'Zapatilla Andina', quantity: 1 },
        { title: 'Medias deportivas', quantity: 3 },
      ],
      carrierName: 'Olva Courier',
      trackingNumber: 'OLV123456',
      trackingUrl: 'https://tracking.example/OLV123456',
      estimatedDelivery: 'entre el 12/01/2027 y el 15/01/2027',
      orderUrl: 'https://tienda.pe/cuenta/pedidos/EJEMPLO',
    },
    content: {
      subject: '{{#if partial}}Parte de tu pedido{{else}}Tu pedido{{/if}} {{orderNumber}} está en camino',
      bodyHtml:
        page(`<p>Hola {{customerName}}, {{#if partial}}parte de tu pedido{{else}}tu pedido{{/if}} <strong>{{orderNumber}}</strong> salió de nuestro almacén.</p>
<ul>{{#each items}}<li>{{quantity}} × {{title}}</li>{{/each}}</ul>
{{#if carrierName}}<p>Lo lleva <strong>{{carrierName}}</strong>{{#if trackingNumber}} con la guía <strong>{{trackingNumber}}</strong>{{/if}}.</p>{{/if}}
{{#if trackingUrl}}<p><a href="{{trackingUrl}}">Sigue tu envío</a></p>{{/if}}
{{#if estimatedDelivery}}<p>Llega {{estimatedDelivery}}.</p>{{/if}}
{{#if partial}}<p>Te avisaremos cuando salga el resto.</p>{{/if}}
{{#if orderUrl}}<p><a href="{{orderUrl}}">Ver mi pedido</a></p>{{/if}}`),
      bodyText: `Hola {{customerName}}, {{#if partial}}parte de tu pedido{{else}}tu pedido{{/if}} {{orderNumber}} salió de nuestro almacén.
{{#each items}}- {{quantity}} × {{title}}
{{/each}}{{#if carrierName}}Lo lleva {{carrierName}}{{#if trackingNumber}} con la guía {{trackingNumber}}{{/if}}.
{{/if}}{{#if trackingUrl}}Sigue tu envío: {{trackingUrl}}
{{/if}}{{#if estimatedDelivery}}Llega {{estimatedDelivery}}.
{{/if}}{{#if partial}}Te avisaremos cuando salga el resto.
{{/if}}{{#if orderUrl}}Ver mi pedido: {{orderUrl}}{{/if}}`,
    },
  },
  {
    code: 'order_delivered',
    mandatory: false,
    required: ['orderNumber'],
    sample: {
      customerName: 'Ana Quispe',
      orderNumber: '#10458',
      partial: false,
      deliveredAt: '15/01/2027 16:20 (hora de Lima)',
      receivedBy: 'Ana Quispe',
      orderUrl: 'https://tienda.pe/cuenta/pedidos/EJEMPLO',
    },
    content: {
      subject:
        '{{#if partial}}Entregamos parte de tu pedido{{else}}Tu pedido{{/if}} {{orderNumber}}{{#if partial}}{{else}} fue entregado{{/if}}',
      bodyHtml:
        page(`<p>Hola {{customerName}}, {{#if partial}}entregamos parte de tu pedido{{else}}tu pedido{{/if}} <strong>{{orderNumber}}</strong>{{#if partial}}{{else}} fue entregado{{/if}} el {{deliveredAt}}{{#if receivedBy}} (recibió {{receivedBy}}){{/if}}.</p>
<p>Si algo no llegó bien, responde este correo o revisa nuestra política de cambios y devoluciones.</p>
{{#if orderUrl}}<p><a href="{{orderUrl}}">Ver mi pedido</a></p>{{/if}}`),
      bodyText: `Hola {{customerName}}, {{#if partial}}entregamos parte de tu pedido{{else}}tu pedido{{/if}} {{orderNumber}}{{#if partial}}{{else}} fue entregado{{/if}} el {{deliveredAt}}{{#if receivedBy}} (recibió {{receivedBy}}){{/if}}.
Si algo no llegó bien, responde este correo o revisa nuestra política de cambios y devoluciones.
{{#if orderUrl}}
Ver mi pedido: {{orderUrl}}{{/if}}`,
    },
  },
  {
    code: 'review_request',
    mandatory: false,
    required: ['orderNumber', 'reviewUrl'],
    sample: {
      customerName: 'Ana',
      orderNumber: '#10458',
      products: [
        { title: 'Polo de algodón para niño', url: 'https://tienda.pe/cuenta/resenas?producto=EJEMPLO' },
      ],
      reviewUrl: 'https://tienda.pe/cuenta/resenas',
    },
    content: {
      subject: '¿Qué te pareció tu compra? Cuéntanos sobre tu pedido {{orderNumber}}',
      bodyHtml:
        page(`<p>Hola {{customerName}}, esperamos que estés disfrutando lo que recibiste con tu pedido <strong>{{orderNumber}}</strong>.</p>
<p>Tu opinión ayuda a otros clientes a elegir. ¿Nos cuentas qué te pareció?</p>
<ul>{{#each products}}<li><a href="{{url}}">{{title}}</a></li>{{/each}}</ul>
<p><a href="{{reviewUrl}}">Escribir mi reseña</a></p>
<p style="color:#555">Publicamos todas las reseñas, positivas o negativas, que cumplan nuestra guía de contenido.</p>`),
      bodyText: `Hola {{customerName}}, esperamos que estés disfrutando lo que recibiste con tu pedido {{orderNumber}}.
Tu opinión ayuda a otros clientes a elegir. ¿Nos cuentas qué te pareció?

{{#each products}}- {{title}}: {{url}}
{{/each}}
Escribir mi reseña: {{reviewUrl}}

Publicamos todas las reseñas, positivas o negativas, que cumplan nuestra guía de contenido.`,
    },
  },
  {
    code: 'question_answered',
    mandatory: false,
    required: ['productTitle', 'answer', 'productUrl'],
    sample: {
      customerName: 'Ana',
      productTitle: 'Polo de algodón para niño',
      question: '¿La talla 8 le queda a un niño de 1,30 m?',
      answer: 'Sí: la talla 8 es para 1,26 a 1,32 m. Revisa la tabla de tallas en la ficha.',
      answeredByStore: true,
      productUrl: 'https://tienda.pe/productos/polo-nino-algodon#preguntas',
    },
    content: {
      subject: 'Respondieron tu pregunta sobre {{productTitle}}',
      bodyHtml:
        page(`<p>Hola {{customerName}}, {{#if answeredByStore}}la tienda respondió{{else}}alguien que compró el producto respondió{{/if}} tu pregunta sobre <strong>{{productTitle}}</strong>.</p>
<p style="color:#555">«{{question}}»</p>
<p>{{answer}}</p>
<p><a href="{{productUrl}}">Ver la pregunta en la tienda</a></p>`),
      bodyText: `Hola {{customerName}}, {{#if answeredByStore}}la tienda respondió{{else}}alguien que compró el producto respondió{{/if}} tu pregunta sobre {{productTitle}}.

«{{question}}»

{{answer}}

Ver la pregunta en la tienda: {{productUrl}}`,
    },
  },
  {
    code: 'support_ticket_received',
    mandatory: true,
    required: ['ticketNumber', 'subject', 'message', 'ticketUrl'],
    sample: {
      requesterName: 'Ana',
      ticketNumber: 'TCK-000123',
      subject: '¿Cuándo llega mi pedido?',
      message: 'Hola, hice el pedido #10458 el lunes y aún no tengo noticias.',
      ticketUrl: 'https://tienda.pe/ayuda/consultas/abc123',
    },
    content: {
      subject: '[{{ticketNumber}}] Recibimos tu consulta: {{subject}}',
      bodyHtml:
        page(`<p>Hola {{requesterName}}, recibimos tu consulta <strong>{{ticketNumber}}</strong> («{{subject}}») y te responderemos lo antes posible.</p>
<div style="white-space:pre-wrap;border-left:3px solid #ddd;padding-left:12px;color:#555">{{message}}</div>
<p>Puedes responder a este correo para agregar información, o <a href="{{ticketUrl}}">ver tu consulta en la tienda</a>.</p>`),
      bodyText: `Hola {{requesterName}}, recibimos tu consulta {{ticketNumber}} («{{subject}}») y te responderemos lo antes posible.

{{message}}

Puedes responder a este correo para agregar información, o ver tu consulta en la tienda: {{ticketUrl}}`,
    },
  },
  {
    code: 'support_reply',
    mandatory: true,
    required: ['ticketNumber', 'subject', 'message', 'ticketUrl'],
    sample: {
      requesterName: 'Ana',
      ticketNumber: 'TCK-000123',
      subject: '¿Cuándo llega mi pedido?',
      message: 'Hola Ana, tu pedido salió hoy con Olva Courier. Te llegará el jueves.',
      agentName: 'Carla',
      solved: true,
      ticketUrl: 'https://tienda.pe/ayuda/consultas/abc123',
    },
    content: {
      subject: '[{{ticketNumber}}] {{subject}}',
      bodyHtml: page(`<p>Hola {{requesterName}},</p>
<div style="white-space:pre-wrap">{{message}}</div>
<p>{{agentName}}<br>Atención al cliente</p>
{{#if solved}}${note('Damos tu consulta por resuelta. Si necesitas algo más, responde a este correo en los próximos 7 días y la reabriremos.')}{{else}}${note('Responde a este correo para continuar la conversación.')}{{/if}}
<p style="color:#555">Consulta {{ticketNumber}}: {{subject}} · <a href="{{ticketUrl}}">Ver la conversación en la tienda</a></p>`),
      bodyText: `Hola {{requesterName}},

{{message}}

{{agentName}}
Atención al cliente

{{#if solved}}Damos tu consulta por resuelta. Si necesitas algo más, responde a este correo en los próximos 7 días y la reabriremos.{{else}}Responde a este correo para continuar la conversación.{{/if}}

Consulta {{ticketNumber}}: {{subject}}
Ver la conversación en la tienda: {{ticketUrl}}`,
    },
  },
  {
    code: 'nps_survey',
    mandatory: false,
    required: ['question', 'surveyUrl'],
    sample: {
      customerName: 'Ana',
      orderNumber: '#10458',
      surveyName: 'NPS después de la entrega',
      question: 'Del 0 al 10, ¿qué tan probable es que nos recomiendes a un amigo o familiar?',
      minLabel: 'Nada probable',
      maxLabel: 'Muy probable',
      scores: [
        { value: '0', url: 'https://tienda.pe/encuesta?token=EJEMPLO&puntaje=0' },
        { value: '10', url: 'https://tienda.pe/encuesta?token=EJEMPLO&puntaje=10' },
      ],
      surveyUrl: 'https://tienda.pe/encuesta?token=EJEMPLO',
      expiresOn: '15/02/2027',
    },
    content: {
      subject: '{{customerName}}, ¿cómo fue tu experiencia con tu pedido {{orderNumber}}?',
      bodyHtml:
        page(`<p>Hola {{customerName}}, gracias por tu compra. Nos ayudaría mucho saber cómo te fue.</p>
<p><strong>{{question}}</strong></p>
<p>{{#each scores}}<a href="{{url}}" style="display:inline-block;min-width:28px;padding:6px 4px;margin:2px;border:1px solid #ccc;border-radius:4px;text-align:center;text-decoration:none">{{value}}</a>{{/each}}</p>
<p style="color:#555">{{minLabel}} · {{maxLabel}}</p>
<p>Toma un clic. Si quieres, en la página puedes contarnos el motivo. Si los números no funcionan, <a href="{{surveyUrl}}">abre la encuesta aquí</a>. El enlace vence el {{expiresOn}}.</p>`),
      bodyText: `Hola {{customerName}}, gracias por tu compra. Nos ayudaría mucho saber cómo te fue.

{{question}}
({{minLabel}} · {{maxLabel}})

Responde aquí: {{surveyUrl}}

El enlace vence el {{expiresOn}}.`,
    },
  },
  {
    code: 'invoice_issued',
    mandatory: true,
    required: ['documentName', 'documentNumber', 'orderNumber'],
    sample: {
      customerName: 'Ana Quispe',
      orderNumber: '#10458',
      documentName: 'boleta de venta electrónica',
      documentNumber: 'B001-00000123',
      creditNote: false,
      total: 'S/ 294.90',
      issuedAt: '15/01/2027',
      pdfUrl: 'https://pse.example/B001-00000123.pdf',
      xmlUrl: 'https://pse.example/B001-00000123.xml',
      orderUrl: 'https://tienda.pe/cuenta/pedidos/EJEMPLO',
    },
    content: {
      subject: 'Tu {{documentName}} {{documentNumber}} del pedido {{orderNumber}}',
      bodyHtml:
        page(`<p>Hola {{customerName}}, emitimos tu {{documentName}} <strong>{{documentNumber}}</strong> del pedido <strong>{{orderNumber}}</strong> por <strong>{{total}}</strong> el {{issuedAt}}.</p>
{{#if creditNote}}<p>Corresponde a la devolución o anulación registrada en tu pedido.</p>{{/if}}
{{#if pdfUrl}}<p><a href="{{pdfUrl}}">Descargar el comprobante (PDF)</a>{{#if xmlUrl}} · <a href="{{xmlUrl}}">XML</a>{{/if}}</p>{{/if}}
{{#if orderUrl}}<p>También lo encuentras en <a href="{{orderUrl}}">tu pedido</a>.</p>{{/if}}
${note('Es un comprobante electrónico informado a SUNAT. Puedes verificar su validez en el portal de SUNAT.')}`),
      bodyText: `Hola {{customerName}}, emitimos tu {{documentName}} {{documentNumber}} del pedido {{orderNumber}} por {{total}} el {{issuedAt}}.
{{#if creditNote}}Corresponde a la devolución o anulación registrada en tu pedido.
{{/if}}{{#if pdfUrl}}Descargar el comprobante (PDF): {{pdfUrl}}
{{/if}}{{#if xmlUrl}}XML: {{xmlUrl}}
{{/if}}{{#if orderUrl}}También lo encuentras en tu pedido: {{orderUrl}}
{{/if}}Es un comprobante electrónico informado a SUNAT. Puedes verificar su validez en el portal de SUNAT.`,
    },
  },
  {
    code: 'return_requested',
    mandatory: true,
    required: ['returnNumber', 'orderNumber'],
    sample: {
      customerName: 'Ana Quispe',
      returnNumber: '#7',
      orderNumber: '#10458',
      approved: true,
      reasonName: 'Talla / no me quedó',
      items: [{ title: 'Zapatilla Andina', quantity: 1 }],
      estimatedRefund: 'S/ 249.90',
      returnsUrl: 'https://tienda.pe/cuenta/pedidos/EJEMPLO',
    },
    content: {
      subject: 'Recibimos tu solicitud de devolución {{returnNumber}}',
      bodyHtml:
        page(`<p>Hola {{customerName}}, registramos tu devolución <strong>{{returnNumber}}</strong> del pedido <strong>{{orderNumber}}</strong> ({{reasonName}}).</p>
<ul>{{#each items}}<li>{{quantity}} × {{title}}</li>{{/each}}</ul>
<p>Reembolso estimado: <strong>{{estimatedRefund}}</strong>, al mismo medio de pago, cuando recibamos y revisemos los productos.</p>
{{#if approved}}<p>Tu devolución está <strong>aprobada</strong>: envía o lleva los productos, en su empaque y con sus etiquetas, siguiendo nuestra política de cambios y devoluciones.</p>{{else}}<p>La revisaremos y te escribiremos para contarte cómo seguir.</p>{{/if}}
{{#if returnsUrl}}<p><a href="{{returnsUrl}}">Ver mi pedido</a></p>{{/if}}`),
      bodyText: `Hola {{customerName}}, registramos tu devolución {{returnNumber}} del pedido {{orderNumber}} ({{reasonName}}).
{{#each items}}- {{quantity}} × {{title}}
{{/each}}Reembolso estimado: {{estimatedRefund}}, al mismo medio de pago, cuando recibamos y revisemos los productos.
{{#if approved}}Tu devolución está aprobada: envía o lleva los productos, en su empaque y con sus etiquetas, siguiendo nuestra política de cambios y devoluciones.{{else}}La revisaremos y te escribiremos para contarte cómo seguir.{{/if}}
{{#if returnsUrl}}Ver mi pedido: {{returnsUrl}}{{/if}}`,
    },
  },
  {
    code: 'return_approved',
    mandatory: true,
    required: ['returnNumber', 'orderNumber'],
    sample: {
      customerName: 'Ana Quispe',
      returnNumber: '#7',
      orderNumber: '#10458',
      estimatedRefund: 'S/ 249.90',
      returnsUrl: 'https://tienda.pe/cuenta/pedidos/EJEMPLO',
    },
    content: {
      subject: 'Aprobamos tu devolución {{returnNumber}}',
      bodyHtml:
        page(`<p>Hola {{customerName}}, aprobamos tu devolución <strong>{{returnNumber}}</strong> del pedido <strong>{{orderNumber}}</strong>.</p>
<p>Envía o lleva los productos siguiendo nuestra política de cambios y devoluciones. Cuando los recibamos y revisemos, te reembolsaremos <strong>{{estimatedRefund}}</strong> al mismo medio de pago.</p>
{{#if returnsUrl}}<p><a href="{{returnsUrl}}">Ver mi pedido</a></p>{{/if}}`),
      bodyText: `Hola {{customerName}}, aprobamos tu devolución {{returnNumber}} del pedido {{orderNumber}}.
Envía o lleva los productos siguiendo nuestra política de cambios y devoluciones. Cuando los recibamos y revisemos, te reembolsaremos {{estimatedRefund}} al mismo medio de pago.
{{#if returnsUrl}}Ver mi pedido: {{returnsUrl}}{{/if}}`,
    },
  },
  {
    code: 'return_inspected',
    mandatory: true,
    required: ['returnNumber', 'orderNumber', 'approvedRefund'],
    sample: {
      customerName: 'Ana Quispe',
      returnNumber: '#7',
      orderNumber: '#10458',
      approvedRefund: 'S/ 249.90',
      partial: true,
      rejectedItems: [{ title: 'Medias deportivas', quantity: 1, notes: 'Producto usado.' }],
      returnsUrl: 'https://tienda.pe/cuenta/pedidos/EJEMPLO',
    },
    content: {
      subject: 'Revisamos tu devolución {{returnNumber}}: te reembolsaremos {{approvedRefund}}',
      bodyHtml:
        page(`<p>Hola {{customerName}}, recibimos y revisamos los productos de tu devolución <strong>{{returnNumber}}</strong> del pedido <strong>{{orderNumber}}</strong>.</p>
<p>Te reembolsaremos <strong>{{approvedRefund}}</strong> al mismo medio de pago. Te avisaremos cuando el reembolso se haga efectivo.</p>
{{#if partial}}<p>No pudimos aceptar estos productos y te los devolveremos:</p>
<ul>{{#each rejectedItems}}<li>{{quantity}} × {{title}}{{#if notes}}: {{notes}}{{/if}}</li>{{/each}}</ul>
<p>Si no estás de acuerdo, responde este correo o registra un reclamo en nuestro Libro de Reclamaciones.</p>{{/if}}
{{#if returnsUrl}}<p><a href="{{returnsUrl}}">Ver mi pedido</a></p>{{/if}}`),
      bodyText: `Hola {{customerName}}, recibimos y revisamos los productos de tu devolución {{returnNumber}} del pedido {{orderNumber}}.
Te reembolsaremos {{approvedRefund}} al mismo medio de pago. Te avisaremos cuando el reembolso se haga efectivo.
{{#if partial}}No pudimos aceptar estos productos y te los devolveremos:
{{#each rejectedItems}}- {{quantity}} × {{title}}{{#if notes}}: {{notes}}{{/if}}
{{/each}}Si no estás de acuerdo, responde este correo o registra un reclamo en nuestro Libro de Reclamaciones.
{{/if}}{{#if returnsUrl}}Ver mi pedido: {{returnsUrl}}{{/if}}`,
    },
  },
  {
    code: 'return_rejected',
    mandatory: true,
    required: ['returnNumber', 'orderNumber'],
    sample: {
      customerName: 'Ana Quispe',
      returnNumber: '#7',
      orderNumber: '#10458',
      afterInspection: false,
      reason: 'El producto muestra señales de uso.',
    },
    content: {
      subject: 'Tu devolución {{returnNumber}} no fue aceptada',
      bodyHtml:
        page(`<p>Hola {{customerName}}, {{#if afterInspection}}revisamos los productos de tu devolución <strong>{{returnNumber}}</strong> (pedido <strong>{{orderNumber}}</strong>) y no pudimos aceptarla: te los devolveremos.{{else}}no pudimos aprobar tu devolución <strong>{{returnNumber}}</strong> del pedido <strong>{{orderNumber}}</strong>.{{/if}}</p>
{{#if reason}}<p>Motivo: {{reason}}</p>{{/if}}
<p>Si no estás de acuerdo, responde este correo o registra un reclamo en nuestro Libro de Reclamaciones.</p>`),
      bodyText: `Hola {{customerName}}, {{#if afterInspection}}revisamos los productos de tu devolución {{returnNumber}} (pedido {{orderNumber}}) y no pudimos aceptarla: te los devolveremos.{{else}}no pudimos aprobar tu devolución {{returnNumber}} del pedido {{orderNumber}}.{{/if}}
{{#if reason}}Motivo: {{reason}}
{{/if}}Si no estás de acuerdo, responde este correo o registra un reclamo en nuestro Libro de Reclamaciones.`,
    },
  },
  {
    code: 'complaint_acknowledgment',
    mandatory: true,
    required: ['code', 'rows', 'dueOn', 'legalNotes'],
    sample: {
      name: 'Ana Quispe',
      kind: 'reclamo',
      code: '2027-000001',
      dueOn: '28/01/2027',
      rows: [
        { label: 'Hoja de reclamación N.°', value: '2027-000001' },
        { label: 'Consumidor', value: 'Ana Quispe' },
        { label: 'Detalle', value: 'El producto llegó dañado.' },
      ],
      legalNotes: [
        'La formulación del reclamo no impide acudir a otras vías de solución de controversias ni es requisito previo para interponer una denuncia ante el INDECOPI.',
      ],
    },
    content: {
      subject: 'Constancia de tu {{kind}} N.° {{code}}',
      bodyHtml:
        page(`<p>Hola {{name}}, registramos tu {{kind}} con el número {{code}}. Te responderemos a más tardar el {{dueOn}}.</p>
<table cellpadding="4" style="border-collapse:collapse">
{{#each rows}}<tr><th align="left" valign="top">{{label}}</th><td>{{value}}</td></tr>
{{/each}}</table>
{{#each legalNotes}}${note('{{this}}')}
{{/each}}`),
      bodyText: `Hola {{name}}, registramos tu {{kind}} con el número {{code}}. Te responderemos a más tardar el {{dueOn}}.

{{#each rows}}{{label}}: {{value}}
{{/each}}
{{#each legalNotes}}{{this}}
{{/each}}`,
    },
  },
  {
    code: 'complaint_response',
    mandatory: true,
    required: ['code', 'response'],
    sample: {
      name: 'Ana Quispe',
      kind: 'reclamo',
      code: '2027-000001',
      filedOn: '07/01/2027',
      response: 'Te enviaremos un producto nuevo sin costo.',
      answeredAt: '10/01/2027 11:00 (hora de Lima)',
      provider: 'Comercial Andina S.A.C. (RUC 20131312955)',
    },
    content: {
      subject: 'Respuesta a tu {{kind}} N.° {{code}}',
      bodyHtml:
        page(`<p>Hola {{name}}, esta es nuestra respuesta a tu {{kind}} N.° {{code}}, registrado el {{filedOn}}.</p>
<p>{{response}}</p>
{{#if answeredAt}}<p>Fecha de respuesta: {{answeredAt}}</p>{{/if}}
{{#if provider}}<p>{{provider}}</p>{{/if}}`),
      bodyText: `Hola {{name}}, esta es nuestra respuesta a tu {{kind}} N.° {{code}}, registrado el {{filedOn}}.

{{response}}
{{#if answeredAt}}
Fecha de respuesta: {{answeredAt}}{{/if}}{{#if provider}}
{{provider}}{{/if}}`,
    },
  },
  // ─── Solicitudes del cliente (transaccionales: las pidió para ese producto) ──
  {
    code: 'back_in_stock',
    mandatory: false,
    required: ['productTitle', 'productUrl'],
    sample: {
      productTitle: 'Zapatilla Andina',
      variantDetails: 'Talla 42 · Negro',
      price: 'S/ 249.90',
      productUrl: 'https://tienda.pe/productos/zapatilla-andina',
    },
    content: {
      subject: 'Volvió: {{productTitle}}',
      bodyHtml:
        page(`<p>Nos pediste avisarte: <strong>{{productTitle}}</strong>{{#if variantDetails}} ({{variantDetails}}){{/if}} ya está disponible{{#if price}} a {{price}}{{/if}}.</p>
<p><a href="{{productUrl}}">Ver el producto</a></p>
${note('Te avisamos una sola vez. Las unidades son limitadas y no las reservamos.')}`),
      bodyText: `Nos pediste avisarte: {{productTitle}}{{#if variantDetails}} ({{variantDetails}}){{/if}} ya está disponible{{#if price}} a {{price}}{{/if}}.

{{productUrl}}

Te avisamos una sola vez. Las unidades son limitadas y no las reservamos.`,
    },
  },
  {
    code: 'price_drop',
    mandatory: false,
    required: ['productTitle', 'productUrl', 'price'],
    sample: {
      productTitle: 'Zapatilla Andina',
      variantDetails: 'Talla 42 · Negro',
      previousPrice: 'S/ 249.90',
      price: 'S/ 199.90',
      productUrl: 'https://tienda.pe/productos/zapatilla-andina',
    },
    content: {
      subject: 'Bajó de precio: {{productTitle}}',
      bodyHtml:
        page(`<p>Nos pediste avisarte: <strong>{{productTitle}}</strong>{{#if variantDetails}} ({{variantDetails}}){{/if}} bajó de {{previousPrice}} a <strong>{{price}}</strong>.</p>
<p><a href="{{productUrl}}">Ver el producto</a></p>
${note('Te avisamos una sola vez. El precio puede volver a cambiar.')}`),
      bodyText: `Nos pediste avisarte: {{productTitle}}{{#if variantDetails}} ({{variantDetails}}){{/if}} bajó de {{previousPrice}} a {{price}}.

{{productUrl}}

Te avisamos una sola vez. El precio puede volver a cambiar.`,
    },
  },
  // ─── Marketing (solo con consentimiento; siempre con el enlace de baja) ───────
  {
    code: 'welcome',
    mandatory: false,
    required: ['unsubscribeUrl'],
    sample: {
      ...marketingSample,
      couponCode: 'MKT7KQ2M9XPA',
      couponDescription: '10 % en tu primera compra',
      couponExpiresOn: '31/01/2027',
    },
    content: {
      subject: 'Bienvenida, {{firstName}}',
      bodyHtml: page(`<p>Hola {{firstName}}, gracias por suscribirte a nuestras novedades.</p>
<p>Te escribiremos con ofertas y lanzamientos, sin llenar tu bandeja.</p>
${couponHtml}
<p><a href="{{storeUrl}}">Ir a la tienda</a></p>
${marketingFooterHtml}`),
      bodyText: `Hola {{firstName}}, gracias por suscribirte a nuestras novedades.
Te escribiremos con ofertas y lanzamientos, sin llenar tu bandeja.
${couponText}
Ir a la tienda: {{storeUrl}}
${marketingFooterText}`,
    },
  },
  ...[1, 2, 3].map((n) => ({
    code: `abandoned_cart_${n}`,
    mandatory: false,
    required: ['unsubscribeUrl', 'cartUrl'],
    sample: {
      ...marketingSample,
      cartUrl: 'https://tienda.pe/carrito',
      lines: [{ title: 'Zapatilla Andina', details: 'Talla 42 · Negro', quantity: 1 }],
      ...(n === 3
        ? {
            couponCode: 'MKT7KQ2M9XPA',
            couponDescription: 'S/ 20 de descuento',
            couponExpiresOn: '31/01/2027',
          }
        : {}),
    },
    content: {
      subject:
        n === 1
          ? 'Dejaste algo en tu carrito'
          : n === 2
            ? '¿Lo pensaste mejor? Tu carrito te espera'
            : 'Un regalo para completar tu compra',
      bodyHtml:
        page(`<p>Hola {{firstName}}, ${n === 1 ? 'guardamos tu carrito para que termines tu compra cuando quieras.' : n === 2 ? 'lo que elegiste sigue en tu carrito. Mira lo que opinan otros clientes antes de decidir.' : 'queremos ayudarte a terminar tu compra.'}</p>
<ul>{{#each lines}}<li>{{title}}{{#if details}} ({{details}}){{/if}} × {{quantity}}</li>{{/each}}</ul>
${couponHtml}
<p><a href="{{cartUrl}}">Volver a mi carrito</a></p>
${note('Los precios y la disponibilidad pueden cambiar hasta que pagues.')}
${marketingFooterHtml}`),
      bodyText: `Hola {{firstName}}, ${n === 1 ? 'guardamos tu carrito para que termines tu compra cuando quieras.' : n === 2 ? 'lo que elegiste sigue en tu carrito. Mira lo que opinan otros clientes antes de decidir.' : 'queremos ayudarte a terminar tu compra.'}

{{#each lines}}- {{title}}{{#if details}} ({{details}}){{/if}} × {{quantity}}
{{/each}}${couponText}
Volver a mi carrito: {{cartUrl}}

Los precios y la disponibilidad pueden cambiar hasta que pagues.
${marketingFooterText}`,
    },
  })),
  {
    code: 'win_back',
    mandatory: false,
    required: ['unsubscribeUrl'],
    sample: {
      ...marketingSample,
      couponCode: 'MKT7KQ2M9XPA',
      couponDescription: '15 % en tu próxima compra',
      couponExpiresOn: '31/01/2027',
    },
    content: {
      subject: '{{firstName}}, te extrañamos',
      bodyHtml:
        page(`<p>Hola {{firstName}}, hace tiempo que no nos visitas. Tenemos novedades que te pueden gustar.</p>
${couponHtml}
<p><a href="{{storeUrl}}">Ver las novedades</a></p>
${marketingFooterHtml}`),
      bodyText: `Hola {{firstName}}, hace tiempo que no nos visitas. Tenemos novedades que te pueden gustar.
${couponText}
Ver las novedades: {{storeUrl}}
${marketingFooterText}`,
    },
  },
  {
    code: 'post_purchase',
    mandatory: false,
    required: ['unsubscribeUrl'],
    sample: { ...marketingSample, orderNumber: '#10458' },
    content: {
      subject: 'Ideas para acompañar tu pedido {{orderNumber}}',
      bodyHtml:
        page(`<p>Hola {{firstName}}, esperamos que estés disfrutando tu pedido <strong>{{orderNumber}}</strong>.</p>
<p>Te dejamos algunas ideas que combinan con lo que compraste.</p>
${couponHtml}
<p><a href="{{storeUrl}}">Ver recomendaciones</a></p>
${marketingFooterHtml}`),
      bodyText: `Hola {{firstName}}, esperamos que estés disfrutando tu pedido {{orderNumber}}.
Te dejamos algunas ideas que combinan con lo que compraste.
${couponText}
Ver recomendaciones: {{storeUrl}}
${marketingFooterText}`,
    },
  },
];

export function builtinTemplate(code: string): BuiltinTemplate | null {
  return BUILTIN_TEMPLATES.find((template) => template.code === code) ?? null;
}
