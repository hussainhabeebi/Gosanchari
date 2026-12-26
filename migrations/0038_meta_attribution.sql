-- Meta Pixel browser ids (_fbp / _fbc cookies, set by the Pixel itself) kept with each enquiry / accepted quote, so a
-- confirmed booking can be matched to the ad click when it is sent to Meta (Conversions API "Purchase").
ALTER TABLE lead_attribution ADD COLUMN fbp TEXT;
ALTER TABLE lead_attribution ADD COLUMN fbc TEXT;
