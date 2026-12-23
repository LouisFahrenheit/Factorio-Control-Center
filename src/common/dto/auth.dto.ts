import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { ALL_ROLES } from '../../shared/fcc-roles';
import type { UserRole } from '../../shared/fcc-roles';

export class LoginDto {
  @ApiProperty({ example: 'admin', description: 'Username' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  username: string;

  @ApiProperty({ example: 'password', description: 'User password' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  password: string;
}

export class CreateUserDto {
  @ApiProperty({ example: 'john' })
  @IsString()
  @MinLength(2, { message: 'invalid_username' })
  @MaxLength(64, { message: 'invalid_username' })
  username: string;

  @ApiProperty({
    example: 'securepassword',
    description: 'Minimum 8 characters',
  })
  @IsString()
  @MinLength(8, { message: 'invalid_password' })
  @MaxLength(256, { message: 'invalid_password' })
  password: string;

  @ApiProperty({
    example: 'moderator',
    enum: [...ALL_ROLES],
    required: false,
  })
  @IsOptional()
  @IsEnum(ALL_ROLES)
  role?: UserRole;

  @ApiProperty({ example: true, required: false })
  @IsBoolean()
  @IsOptional()
  enabled?: boolean;

  @ApiProperty({
    example: ['servers', 'saves'],
    required: false,
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(32)
  @IsString({ each: true })
  @MaxLength(32, { each: true })
  tabs?: string[];

  @ApiProperty({
    example: ['*'],
    required: false,
    type: [String],
    description: 'Instance IDs the user can access. Use ["*"] for all.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(256)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  instance_ids?: string[];
}

export class UpdateUserDto {
  @ApiProperty({ required: false, description: 'Minimum 8 characters' })
  @IsOptional()
  @IsString()
  @MinLength(8, { message: 'invalid_password' })
  @MaxLength(256, { message: 'invalid_password' })
  password?: string;

  @ApiProperty({
    required: false,
    enum: [...ALL_ROLES],
  })
  @IsOptional()
  @IsEnum(ALL_ROLES)
  role?: UserRole;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiProperty({ required: false, type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(32)
  @IsString({ each: true })
  @MaxLength(32, { each: true })
  tabs?: string[];

  @ApiProperty({ required: false, type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(256)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  instance_ids?: string[];
}

export class Verify2faDto {
  @ApiProperty({
    description: 'Temporary challenge token issued after password check',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  challengeToken: string;

  @ApiProperty({
    example: '123456',
    description: '6-digit TOTP code or backup recovery code',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  code: string;
}

export class Enable2faDto {
  @ApiProperty({
    example: '123456',
    description: '6-digit TOTP code from authenticator app',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  code: string;
}

export class Disable2faDto {
  @ApiProperty({
    required: false,
    description: 'Current password for confirmation',
  })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  password?: string;

  @ApiProperty({
    required: false,
    description: '6-digit TOTP code for confirmation',
  })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  code?: string;
}

export class SetupAdminDto {
  @ApiProperty({ example: 'admin', description: 'Administrator username' })
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  username: string;

  @ApiProperty({
    example: 'password123',
    description: 'Administrator password (minimum 8 characters)',
  })
  @IsString()
  @MinLength(8, { message: 'invalid_password' })
  @MaxLength(256, { message: 'invalid_password' })
  password: string;
}
