import { inflateSync } from "node:zlib";
import {
  PDFArray,
  PDFDict,
  PDFName,
  PDFNumber,
  PDFObjectParser,
  PDFParser,
  PDFRawStream,
  type PDFObject,
} from "pdf-lib";

// Structural streams contain objects and cross references, not page images.
const MAX_STRUCTURAL_BYTES = 16 * 1024 * 1024;
const MAX_OBJECTS = 50_000;
const MAX_DEPTH = 100;

function boundedInteger(value: PDFObject | undefined, max: number) {
  const n = value instanceof PDFNumber ? value.asNumber() : NaN;
  if (!Number.isSafeInteger(n) || n < 0 || n > max) throw new Error("PDF structure limit");
  return n;
}

function unambiguousName(name: PDFName) {
  // pdf-lib 1.17 does not interpret lower-case hex escapes consistently. Reject
  // ambiguous names instead of inspecting a different document than the reader.
  const value = name.decodeText();
  if (/#[\da-f]{2}/i.test(value)) throw new Error("PDF ambiguous name encoding");
  return value;
}

/** Bound work before pdf-lib expands object streams or trusts their counters. */
export async function validatePdfResourceLimits(bytes: Uint8Array) {
  const budget = { objects: 0, structuralBytes: 0, entries: 0 };
  const visitedStreams = new Set<PDFRawStream>();

  const guard = <T extends PDFObjectParser>(parser: T, allowStreams: boolean): T => {
    const parse = parser.parseObject.bind(parser);
    let depth = 0;
    parser.parseObject = () => {
      if (++budget.objects > MAX_OBJECTS || ++depth > MAX_DEPTH)
        throw new Error("PDF complexity limit");
      try {
        const object = parse();
        if (object instanceof PDFName) unambiguousName(object);
        const dict = object instanceof PDFRawStream ? object.dict : object;
        if (dict instanceof PDFDict) for (const name of dict.keys()) unambiguousName(name);
        if (object instanceof PDFRawStream) {
          if (!allowStreams) throw new Error("PDF nested object stream");
          inspectStream(object);
        }
        return object;
      } finally {
        depth--;
      }
    };
    return parser;
  };

  const inspectStream = (stream: PDFRawStream) => {
    if (visitedStreams.has(stream)) return;
    visitedStreams.add(stream);
    const dict = stream.dict;
    const type = dict.lookup(PDFName.of("Type"));
    if (!(type instanceof PDFName) || !["ObjStm", "XRef"].includes(unambiguousName(type))) return;
    const filter = dict.lookup(PDFName.of("Filter"));
    const filters = filter instanceof PDFArray ? filter.asArray() : filter ? [filter] : [];
    if (filters.length > 4) throw new Error("PDF filter limit");
    let decoded: Uint8Array = stream.contents;
    for (const entry of filters) {
      const name = dict.context.lookup(entry);
      if (!(name instanceof PDFName) || unambiguousName(name) !== "FlateDecode")
        throw new Error("PDF unsupported structural filter");
      const remaining = MAX_STRUCTURAL_BYTES - budget.structuralBytes;
      if (remaining <= 0) throw new Error("PDF expansion limit");
      decoded = inflateSync(decoded, { maxOutputLength: remaining });
      budget.structuralBytes += decoded.length;
    }
    if (!filters.length) budget.structuralBytes += decoded.length;
    if (budget.structuralBytes > MAX_STRUCTURAL_BYTES) throw new Error("PDF expansion limit");

    if (type === PDFName.of("ObjStm")) {
      const count = boundedInteger(dict.lookup(PDFName.of("N")), MAX_OBJECTS);
      const first = boundedInteger(dict.lookup(PDFName.of("First")), decoded.length);
      const header = guard(
        PDFObjectParser.forBytes(decoded.subarray(0, first), dict.context),
        false,
      );
      const offsets: number[] = [];
      for (let i = 0; i < count; i++) {
        boundedInteger(header.parseObject(), Number.MAX_SAFE_INTEGER);
        const offset = boundedInteger(header.parseObject(), decoded.length - first);
        if (i > 0 && offset <= offsets[i - 1]!) throw new Error("PDF object offsets");
        offsets.push(offset);
      }
      for (let i = 0; i < offsets.length; i++) {
        const start = first + offsets[i]!;
        const end = i + 1 < offsets.length ? first + offsets[i + 1]! : decoded.length;
        guard(
          PDFObjectParser.forBytes(decoded.subarray(start, end), dict.context),
          false,
        ).parseObject();
      }
    } else {
      const size = boundedInteger(dict.lookup(PDFName.of("Size")), MAX_OBJECTS);
      const index = dict.lookup(PDFName.of("Index"));
      let count = size;
      if (index) {
        if (!(index instanceof PDFArray) || index.size() % 2 || index.size() > MAX_OBJECTS)
          throw new Error("PDF cross reference index");
        count = 0;
        for (let i = 0; i < index.size(); i += 2) {
          const start = boundedInteger(index.lookup(i), MAX_OBJECTS);
          const length = boundedInteger(index.lookup(i + 1), MAX_OBJECTS);
          if (start + length > size) throw new Error("PDF cross reference range");
          count += length;
        }
      }
      budget.entries += count;
      if (budget.entries > MAX_OBJECTS) throw new Error("PDF cross reference count");
      const widths = dict.lookup(PDFName.of("W"));
      if (!(widths instanceof PDFArray) || widths.size() !== 3)
        throw new Error("PDF cross reference widths");
      const width = [0, 1, 2].reduce(
        (sum, index) => sum + boundedInteger(widths.lookup(index), 8),
        0,
      );
      if (!width || count * width > decoded.length) throw new Error("PDF cross reference length");
    }
  };

  await guard(new PDFParser(bytes, 100, true), true).parseDocument();
}
