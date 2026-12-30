/* The drawings in the portals: trucks by trailer type, the road, the map, and
 * the pictures on empty pages. Plain line work in the text colour, so day and
 * night need nothing extra. Everything here returns markup and touches nothing.
 */
(function () {
  'use strict';
  var A = window.USR, STATES = window.USR_STATES || {};

  function svg(cls, box, inner, label) {
    return '<svg class="' + cls + '" viewBox="' + box + '"' +
      (label ? ' role="img" aria-label="' + A.esc(label) + '"' : ' aria-hidden="true"') + '>' + inner + '</svg>';
  }

  /* ── trucks, 240 × 72, facing right ─────────────────────────── */

  function wheel(x) {
    return '<g class="wh" style="transform-origin:' + x + 'px 59px"><circle class="ty" cx="' + x + '" cy="59" r="8"/>' +
      '<circle class="hub" cx="' + x + '" cy="59" r="3.4"/><path class="sp" d="M' + x + ' 52.6v2.6M' + x + ' 62.8v2.6"/></g>';
  }
  // A Freightliner Cascadia: tall roof that falls to a raked windshield, short
  // sloping hood, swept headlight, skirts down to the drive wheels.
  var TRACTOR =
    '<path class="ln" d="M127 53h38"/>' +                                                    // frame
    '<path class="bd" d="M159 49V12.500q0-4 4-4h15c9.500 0 14.500 5.500 19 15.500l9.500 13.500c9 .9 16.500 2.900 20.800 6.200q3.700 2.800 4.300 9.300l.6 9h-7.700a10.700 10.700 0 0 0-21.400 0H165.500V49z"/>' +
    '<path class="gl" d="M187.500 25.500h4.500l7.300 11.700v1.800h-11.800z"/><path class="gl" d="M195.300 25.500l8.700 12.300"/>' +      // door window, pillar
    '<rect class="gl" x="167" y="26" width="9" height="8.500" rx="1.500"/>' +                       // sleeper window
    '<path class="lt" d="M183.500 23v26M165.500 49h37.500M160 20.500h33.500"/>' +                      // door, skirt, roof cap
    '<path class="ln" d="M188.500 44h4M188 55.500h9"/>' +                                           // handle, step
    '<rect class="bd" x="200.500" y="29.500" width="3.600" height="9.500" rx="1.200"/>' +            // mirror
    '<path class="hub" d="M220.500 46q6.800.6 9.700 3.900l.6 3.900q-7.200-.8-10.300-7.800z"/>' +           // headlight
    '<path class="ln" d="M224.500 57.500h7.500"/>';                                                 // bumper
  var AXLES = [134, 153, 214];                                                             // two drive, one steer
  var FIFTH = '<path class="ln" d="M136 49.500h17l3 3"/>';                                  // the plate a trailer sits on
  var TAIL = '<path class="ln" d="M6 53h146"/>';
  var LEGS = '<path class="ln" d="M112 51v11M118 51v11M109 62h12"/>';
  var BOX = '<rect class="bd" x="4" y="9" width="142" height="42" rx="2.5"/>';
  var TRAILER = {
    'Dry Van': BOX + '<path class="lt" d="M22 9v42M40 9v42M58 9v42M76 9v42M94 9v42M112 9v42M130 9v42"/>' + LEGS,
    'Reefer': BOX + '<path class="lt" d="M4 17h142M4 43h142"/><rect class="bd" x="146" y="13" width="8" height="20" rx="1.5"/>' +
      '<path class="lt" d="M70 23v14M64 26.500l12 7M76 26.500l-12 7"/>' + LEGS,
    'Flatbed': '<path class="bd" d="M4 44h144v6H4z"/><path class="bd" d="M144 26h4v18h-4z"/>' +
      '<path class="lt" d="M20 44V32h52v12M78 44V32h52v12M20 38h52M78 38h52M34 32v12M58 32v12M92 32v12M116 32v12"/>' + LEGS,
    'Step Deck': '<path class="bd" d="M4 50v-5h106l6-9h32v5h-29l-6 9z"/><path class="lt" d="M24 45V22h64v23M24 33h64M56 22v23"/>',
    'Tanker': '<rect class="bd" x="4" y="14" width="142" height="34" rx="16"/><path class="lt" d="M38 14v34M75 14v34M112 14v34"/>' +
      '<path class="bd" d="M68 9h14v5H68z"/>' + LEGS,
    'Car Hauler': '<path class="ln" d="M4 50h142M4 26h142M4 50V26M40 50V26M76 50V26M112 50V26M146 50V20"/>' +
      [[8, 25], [54, 25], [100, 25], [8, 49], [54, 49], [100, 49]].map(function (c) {
        return '<path class="bd" d="M' + c[0] + ' ' + (c[1] - 3) + 'v-5l7-1.5 6-6h12l7 6 6 1.500v5z"/>'; }).join(''),
    'Power Only': ''
  };
  var REAR = { 'Step Deck': [18, 36] };

  function truck(kind, label) {
    var t = TRAILER[kind];
    if (t == null) { kind = 'Dry Van'; t = TRAILER[kind]; }
    var rear = REAR[kind] || [22, 41];
    return svg('truck' + (t ? '' : ' solo'), t ? '0 4 240 66' : '122 4 118 66',
      '<g class="bob">' + (t ? t + TAIL : FIFTH) + TRACTOR + '</g>' + (t ? rear : []).concat(AXLES).map(wheel).join(''), label);
  }

  /* ── the map ────────────────────────────────────────────────── */

  // Too small to hold two letters.
  var TINY = { CT: 1, DE: 1, DC: 1, MD: 1, MA: 1, NH: 1, NJ: 1, RI: 1, VT: 1, HI: 1 };

  // counts: { OH: 4, TX: 1 }. States with drivers are filled, the more the
  // whiter, and are the only ones that can be pressed.
  function map(counts, on) {
    var top = Math.max.apply(null, [1].concat(Object.keys(counts).map(function (k) { return counts[k]; })));
    return '<svg class="map" viewBox="0 0 975 610" role="group" aria-label="Drivers by state">' +
      Object.keys(STATES).map(function (k) {
        var s = STATES[k], n = counts[k] || 0, at = s[3];
        return '<g class="st' + (n ? ' has' : '') + (on === k ? ' on' : '') + '" data-st="' + k + '"' +
          (n ? ' role="button" tabindex="0" aria-pressed="' + (on === k) + '" aria-label="' + s[0] + ', ' + n + (n === 1 ? ' driver' : ' drivers') + '"' +
               ' style="--l:' + (0.42 + 0.58 * Math.sqrt(n / top)).toFixed(2) + '"' : '') + '>' +
          '<path d="' + s[1] + '"/>' +
          (n ? '<text x="' + at[0] + '" y="' + (at[1] + (TINY[k] ? 4 : 0)) + '">' + n + '</text>'
             : TINY[k] ? '' : '<text class="ab" x="' + at[0] + '" y="' + (at[1] + 4) + '">' + k + '</text>') +
          '<title>' + s[0] + ': ' + (n || 'no') + (n === 1 ? ' driver' : ' drivers') + '</title></g>';
      }).join('') + '</svg>';
  }

  // One state alone, for a driver's card.
  function state(k) {
    var s = STATES[String(k || '').toUpperCase()];
    if (!s) return '';
    var b = s[2], m = Math.max(b[2], b[3]), p = m * 0.05;
    return svg('shape', (b[0] - (m - b[2]) / 2 - p) + ' ' + (b[1] - (m - b[3]) / 2 - p) + ' ' + (m + 2 * p) + ' ' + (m + 2 * p),
      '<path d="' + s[1] + '" vector-effect="non-scaling-stroke"/>');
  }

  /* ── pictures for empty pages, 240 × 120 ────────────────────── */

  var ROAD = '<path class="ln" d="M8 108h224"/><path class="dash" d="M8 114h224"/>';
  var PIC = {
    road: '<path class="lt" d="M150 100V52M138 52h52v-26h-52zM146 34h36M146 41h24"/><path class="lt" d="M178 100V52"/>' + ROAD +
      '<g class="rolls" transform="translate(16 62) scale(.62)">' + '<g class="bob">' + TRAILER['Dry Van'] + TAIL + TRACTOR + '</g>' + [22, 41].concat(AXLES).map(wheel).join('') + '</g>',
    ask: '<path class="bd" d="M82 22h76q5 0 5 5v77q0 5-5 5H82q-5 0-5-5V27q0-5 5-5z"/><path class="bd" d="M104 16h32v12h-32z"/>' +
      '<path class="lt" d="M90 44h32M90 54h44M90 78h60M90 88h40"/><path class="tick" d="M128 66l8 8 18-22"/>',
    phone: '<rect class="bd" x="97" y="12" width="46" height="92" rx="8"/><path class="lt" d="M113 19h14M112 97h16"/>' +
      '<path class="ln buzz" d="M158 40q9 18 0 36M170 32q14 26 0 52M82 40q-9 18 0 36M70 32q-14 26 0 52"/><path class="lt" d="M106 44h28M106 54h20M106 64h24"/>',
    offer: '<path class="ln" d="M66 108V60M174 108V60"/><rect class="bd" x="46" y="16" width="148" height="50" rx="4"/>' +
      '<path class="lt" d="M60 32h64M60 42h92M60 52h48"/><circle class="bd" cx="166" cy="41" r="11"/><path class="tick" d="M161 41l4 4 7-8"/>' + ROAD,
    chat: '<path class="bd" d="M50 24h84q8 0 8 8v30q0 8-8 8H78L62 84V70H50q-8 0-8-8V32q0-8 8-8z"/><path class="lt" d="M58 40h62M58 52h38"/>' +
      '<path class="bd" d="M122 58h68q8 0 8 8v24q0 8-8 8h-8v12l-14-12h-46q-8 0-8-8V66q0-8 8-8z"/><g class="typing"><circle cx="144" cy="78" r="3"/><circle cx="156" cy="78" r="3"/><circle cx="168" cy="78" r="3"/></g>'
  };

  function pic(name) { return svg('pic', '0 0 240 120', PIC[name] || PIC.road); }

  /* ── small icons, 24 × 24 ───────────────────────────────────── */

  var I = {
    start: 'M4 11l8-7 8 7v8.500a1 1 0 0 1-1 1h-4.500v-6h-5v6H5a1 1 0 0 1-1-1z',
    find: 'M10.5 4a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13zM15.3 15.300L20.5 20.5',
    offers: 'M4 8.500h16v11H4zM9 8.500V6a1.5 1.5 0 0 1 1.5-1.500h3A1.5 1.5 0 0 1 15 6v2.500M4 13h16M12 12v2',
    hiring: 'M4 5h4.500v14H4zM10 5h4v9h-4zM15.5 5H20v6h-4.500z',
    requests: 'M6 4h9l4 4v12H6zM14.5 4v4.500H19M9 12.500h7M9 16h5',
    chat: 'M4 5h16v11.500H11L6.5 20v-3.500H4zM8 9h8M8 12.500h5',
    company: 'M4 20V6l8-2.500V20M12 9h8v11M3 20h18M7 9h2M7 12.500h2M7 16h2M15.5 12.500h1.500M15.5 16h1.5',
    credits: 'M3.5 6.500h17v11h-17zM3.5 10.500h17M7 14.500h3',
    settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.800v4.400M9 14.800v4.4',
    profile: 'M12 4.200a3.8 3.8 0 1 1 0 7.6 3.8 3.8 0 0 1 0-7.600zM4.5 20.500c.8-4 3.8-6 7.5-6s6.7 2 7.5 6',
    cdl: 'M3.5 5.500h17v13h-17zM8.5 9a1.8 1.8 0 1 1 0 3.6 1.8 1.8 0 0 1 0-3.600zM5.8 16c.4-1.6 1.5-2.3 2.7-2.300s2.3.7 2.7 2.300M14 10h4M14 13.500h4',
    more: 'M5.5 12h.01M12 12h.01M18.5 12h.01',
    phone: 'M6.5 4h3l1.5 4-2 1.500a10 10 0 0 0 5 5l1.5-2 4 1.500v3a1.5 1.5 0 0 1-1.5 1.500A13.5 13.5 0 0 1 5 5.5 1.5 1.5 0 0 1 6.5 4z',
    lock: 'M6 10.500h12v9.500H6zM8.5 10.500V7.500a3.5 3.5 0 0 1 7 0v3',
    bell: 'M6.5 16.500V11a5.5 5.5 0 0 1 11 0v5.500l1.5 1.500H5zM10 20.500h4',
    close: 'M6 6l12 12M18 6L6 18',
    back: 'M14.5 5l-7 7 7 7',
    turn: 'M5 9a7.5 7.5 0 0 1 13.5-1M19 4.500V8.500h-4M19 15a7.5 7.5 0 0 1-13.5 1M5 19.500v-4h4',
    send: 'M4 11.500L20 4l-6 16-3-6.500z'
  };
  function icon(n) { return svg('i i-' + n, '0 0 24 24', '<path d="' + (I[n] || '') + '"/>'); }

  A.art = { truck: truck, map: map, state: state, pic: pic, icon: icon, STATES: STATES };
})();
