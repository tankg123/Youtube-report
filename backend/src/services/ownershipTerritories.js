// ISO 3166-1 alpha-2 territories supported by the Content ID territory picker.
const countries = new Set(`AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ
BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ
CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ
DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR
GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY
HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP
KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY
MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ
NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY
QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ
TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ
VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW`.split(/\s+/));

// The input belongs to one owner. Positive grants can span multiple entries of the
// same right. An empty exclusion is YouTube's other encoding for worldwide rights.
function compactOwnershipRights(rights) {
  const includes = new Map();
  const worldwide = new Set();
  for (const { type, territories, exclude } of rights) {
    if (exclude) {
      if (!territories.length) worldwide.add(type);
    } else {
      if (!includes.has(type)) includes.set(type, new Set());
      const codes = includes.get(type);
      for (const code of territories) codes.add(code.trim().toUpperCase());
    }
  }
  for (const [type, codes] of includes) {
    if (codes.size === countries.size && [...codes].every(code => countries.has(code))) worldwide.add(type);
  }
  if (!worldwide.size) return rights;
  const emitted = new Set();
  const result = [];
  for (const right of rights) {
    if (!worldwide.has(right.type) || (right.exclude && right.territories.length)) {
      result.push(right);
    } else if (!emitted.has(right.type)) {
      result.push({ type: right.type, territories: ["WW"] });
      emitted.add(right.type);
    }
  }
  return result;
}

module.exports = { compactOwnershipRights };
