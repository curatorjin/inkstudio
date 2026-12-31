//! Zip archives of document formats. Entries are borrowed from the file, so threads can unpack
//! them at the same time.

use super::{damaged, reader::Reader};
use std::borrow::Cow;
use std::collections::HashMap;
use std::io::Read;

/// The largest entry that is unpacked: a layer of 32768 × 32768 px takes 4 GB, no single file of a
/// document comes near.
const MAX_ENTRY: u64 = 2 << 30;

struct Entry<'a> {
    method: u16,
    data: &'a [u8],
    size: u64,
}

pub struct Zip<'a> {
    entries: HashMap<String, Entry<'a>>,
}

impl<'a> Zip<'a> {
    pub fn open(bytes: &'a [u8]) -> Result<Self, String> {
        // The end record is followed by a comment of up to 64 KiB.
        let from = bytes.len().saturating_sub(22 + 0xffff);
        let end = bytes[from..].windows(4).rposition(|w| w == b"PK\x05\x06").ok_or_else(damaged)? + from;
        let mut r = Reader::at(bytes, end + 10)?;
        let mut count = u64::from(r.u16_le()?);
        r.u32_le()?;
        let mut start = u64::from(r.u32_le()?);
        if (count == 0xffff || start == 0xffff_ffff) && end >= 20 && bytes[end - 20..].starts_with(b"PK\x06\x07") {
            let record = Reader::at(bytes, end - 12)?.u64_le()? as usize;
            let mut r = Reader::at(bytes, record.checked_add(32).ok_or_else(damaged)?)?;
            count = r.u64_le()?;
            r.u64_le()?;
            start = r.u64_le()?;
        }
        let mut r = Reader::at(bytes, usize::try_from(start).map_err(|_| damaged())?)?;
        let mut entries = HashMap::new();
        for _ in 0..count {
            if r.take(4)? != b"PK\x01\x02" {
                return Err(damaged());
            }
            r.take(6)?;
            let method = r.u16_le()?;
            r.take(8)?;
            let mut packed = u64::from(r.u32_le()?);
            let mut size = u64::from(r.u32_le()?);
            let (name_len, extra_len, comment_len) = (r.u16_le()?, r.u16_le()?, r.u16_le()?);
            r.take(8)?;
            let mut offset = u64::from(r.u32_le()?);
            let name = String::from_utf8_lossy(r.take(name_len.into())?).replace('\\', "/");
            let mut extra = Reader::new(r.take(extra_len.into())?);
            r.take(comment_len.into())?;
            while extra.left() >= 4 {
                let (id, len) = (extra.u16_le()?, extra.u16_le()?);
                let Ok(field) = extra.take(len.into()) else { break };
                if id == 1 {
                    let mut field = Reader::new(field);
                    for value in [&mut size, &mut packed, &mut offset] {
                        if *value == 0xffff_ffff {
                            *value = field.u64_le()?;
                        }
                    }
                }
            }
            // A cut off archive still gives the entries that are there.
            let data = (|| {
                let mut local = Reader::at(bytes, usize::try_from(offset).ok()?.checked_add(26)?).ok()?;
                let skip = usize::from(local.u16_le().ok()?) + usize::from(local.u16_le().ok()?);
                local.take(skip).ok()?;
                local.take(usize::try_from(packed).ok()?).ok()
            })();
            if let Some(data) = data {
                entries.insert(name.trim_start_matches("./").to_string(), Entry { method, data, size });
            }
        }
        Ok(Self { entries })
    }

    pub fn has(&self, name: &str) -> bool {
        self.entries.contains_key(name)
    }

    pub fn names(&self) -> impl Iterator<Item = &str> {
        self.entries.keys().map(String::as_str)
    }

    pub fn read(&self, name: &str) -> Result<Cow<'a, [u8]>, String> {
        let entry = self.entries.get(name).ok_or_else(damaged)?;
        match entry.method {
            0 => Ok(Cow::Borrowed(entry.data)),
            8 if entry.size <= MAX_ENTRY => {
                let mut out = Vec::with_capacity(entry.size.min(64 << 20) as usize);
                let mut packed = flate2::read::DeflateDecoder::new(entry.data).take(entry.size);
                packed.read_to_end(&mut out).map_err(|_| damaged())?;
                (out.len() as u64 == entry.size).then_some(Cow::Owned(out)).ok_or_else(damaged)
            }
            _ => Err(damaged()),
        }
    }
}
