import { ComponentFixture, TestBed } from '@angular/core/testing';

import { OrbComponent } from './apporb';

describe('OrbComponent', () => {
  let component: OrbComponent;
  let fixture: ComponentFixture<OrbComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [OrbComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(OrbComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
