// CADAM smoke-test model: parametric trail-runner shoe tag / geometry coupon.
// Units: millimetres. Intended to validate the OpenSCAD export pipeline.
length = 72;
width = 28;
thickness = 4;
corner_radius = 5;
hole_diameter = 5;
hole_offset = 8;
label_depth = 0.6;

$fn = 48;

module rounded_plate(l, w, h, r) {
  linear_extrude(height = h)
    offset(r = r)
      square([l - 2*r, w - 2*r], center = true);
}

difference() {
  translate([0, 0, thickness/2])
    rounded_plate(length, width, thickness, corner_radius);

  translate([-length/2 + hole_offset, 0, thickness/2])
    cylinder(d = hole_diameter, h = thickness + 1, center = true);

  translate([length/2 - hole_offset, 0, thickness/2])
    cylinder(d = hole_diameter, h = thickness + 1, center = true);

  // Shallow central relief groove provides a second feature to validate.
  translate([0, 0, thickness - label_depth/2])
    cube([length * 0.42, 1.2, label_depth + 0.1], center = true);
}
