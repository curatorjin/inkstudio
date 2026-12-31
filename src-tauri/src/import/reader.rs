//! Reading numbers from a file without ever running past its end.

use super::damaged;

#[derive(Clone, Copy)]
pub struct Reader<'a> {
    pub bytes: &'a [u8],
    pub pos: usize,
}

macro_rules! numbers {
    ($($be:ident $le:ident $type:ty),*) => {$(
        #[allow(dead_code)]
        pub fn $be(&mut self) -> Result<$type, String> {
            Ok(<$type>::from_be_bytes(self.array()?))
        }
        #[allow(dead_code)]
        pub fn $le(&mut self) -> Result<$type, String> {
            Ok(<$type>::from_le_bytes(self.array()?))
        }
    )*};
}

impl<'a> Reader<'a> {
    pub fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, pos: 0 }
    }

    pub fn at(bytes: &'a [u8], pos: usize) -> Result<Self, String> {
        (pos <= bytes.len()).then_some(Self { bytes, pos }).ok_or_else(damaged)
    }

    pub fn left(&self) -> usize {
        self.bytes.len().saturating_sub(self.pos)
    }

    pub fn take(&mut self, len: usize) -> Result<&'a [u8], String> {
        let end = self.pos.checked_add(len).ok_or_else(damaged)?;
        let part = self.bytes.get(self.pos..end).ok_or_else(damaged)?;
        self.pos = end;
        Ok(part)
    }

    pub fn array<const N: usize>(&mut self) -> Result<[u8; N], String> {
        self.take(N)?.try_into().map_err(|_| damaged())
    }

    numbers!(u8_be u8 u8, u16_be u16_le u16, u32_be u32_le u32, i32_be i32_le i32, u64_be u64_le u64, f32_be f32_le f32, f64_be f64_le f64);
}
